const { randomUUID } = require('node:crypto');
const { ProviderError, safeError } = require('../../shared/providerError');
const { artwork } = require('./normalize');
const { elementIconUrl } = require('./icons');

const tracks = {
  daily: { resource: 'arena-daily', method: 'dailyArena', wins: 'da_daily_wins',
    progressPeriod: 'da_day', rewardPeriod: 'day', seconds: 86400 },
  weekly: { resource: 'arena-weekly', method: 'battleArena', wins: 'ba_weekly_wins',
    progressPeriod: 'ba_current_week', rewardPeriod: 'week', seconds: 604800 },
};
const iso = value => value == null ? null : new Date(value).toISOString();
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const identifier = value => typeof value === 'string' && /^[\w .-]{1,80}$/.test(value);
const fail = code => { throw new ProviderError(code, 'arena'); };
const invalid = () => fail('invalid-payload');

function normalizeReward(value) {
  if (!object(value) || !identifier(value.currency)) invalid();
  const reward = { type: value.currency };
  if (integer(value.amount)) reward.amount = value.amount;
  if (value.currency === 'miscrit') {
    if (!integer(value.data?.id, 1)) invalid();
    return { ...reward, miscritId: value.data.id,
      rarity: identifier(value.data.rarity) ? value.data.rarity : null,
      element: identifier(value.data.element) ? value.data.element : null };
  }
  const id = value.data?.id ?? value.id;
  if (integer(id) || identifier(id)) reward.id = id;
  return reward;
}

function observation(track, raw, startedAt, fetchedAt, previous) {
  const info = raw?.info;
  if (!object(info) || !object(info.stats) || !object(info.rewards)) invalid();
  const periodId = info.rewards[track.rewardPeriod];
  const progressPeriod = info.stats[track.progressPeriod];
  const wins = info.stats[track.wins];
  if (!integer(periodId) || !integer(progressPeriod) || !integer(wins)) invalid();
  if (progressPeriod !== periodId) fail('period-mismatch');
  const seconds = info.time_left;
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > track.seconds) invalid();
  // Use the start of the request as a conservative bound on observation time.
  const resets = startedAt + Math.floor(seconds * 1000);
  if (resets <= fetchedAt || (previous?.periodId === periodId && Date.parse(previous.resetsAt) <= fetchedAt)) {
    fail('period-expired');
  }
  const milestones = Object.entries(info.rewards)
    .filter(([key]) => /^[1-9][0-9]*$/.test(key))
    .map(([key, value]) => {
      const requiredWins = Number(key);
      if (!integer(requiredWins, 1)) invalid();
      return { requiredWins, reached: wins >= requiredWins, winsRemaining: Math.max(0, requiredWins - wins),
        reward: normalizeReward(value) };
    }).sort((a, b) => a.requiredWins - b.requiredWins);
  if (!milestones.length) invalid();
  return { periodId, wins, resetsAt: iso(resets), fetchedAt: iso(fetchedAt), refreshId: randomUUID(),
    nextRequiredWins: milestones.find(tier => !tier.reached)?.requiredWins ?? null, milestones };
}

function enrich(milestones, species) {
  return milestones.map(tier => {
    const reward = tier.reward;
    if (reward.type !== 'miscrit') return tier;
    const name = species.get(reward.miscritId)?.names?.[0];
    const resolved = typeof name === 'string' && Boolean(name.trim());
    return { ...tier, reward: { ...reward, name: resolved ? name : null,
      artwork: resolved ? artwork(name) : null, elementIconUrl: elementIconUrl(reward.element) } };
  });
}

function createArena({ store, authenticated, acceptsAccount, now, report, refreshMs }) {
  const retryMs = Math.min(refreshMs || 60000, 60000);
  let pending = null;
  const connected = state => state.status === 'connected' && acceptsAccount(state.accountId);
  function readRows(state) {
    const observations = connected(state) ? store.readArena() : {};
    return Object.entries(tracks).map(([name, track]) => {
      const row = observations[name];
      return { name, track, row: row?.generation === state.generation ? row : null };
    });
  }
  const eligible = (row, at) => !row || row.next_due <= at;
  const log = error => {
    try { report(safeError(error)); } catch { /* Preserve the cached response. */ }
  };

  function read() {
    const state = store.state();
    const isConnected = connected(state);
    const rows = readRows(state);
    const at = now();
    const available = rows.some(({ row }) => Date.parse(row?.payload?.resetsAt) > at);
    const catalog = available ? store.getCatalog(['species']).get('species')?.payload : null;
    const species = new Map((catalog?.rows ?? []).map(value => [value.id, value]));
    const data = Object.fromEntries(rows.map(({ name, row }) => {
      const current = Date.parse(row?.payload?.resetsAt) > at ? row.payload : null;
      const status = current ? (row.status !== 'ready' || eligible(row, at) ? 'stale' : 'ready')
        : !isConnected || row ? 'unavailable' : 'pending';
      return [name, { status, fetchedAt: current?.fetchedAt ?? null, refreshId: current?.refreshId ?? null,
        lastAttemptAt: iso(row?.attempted), lastAttemptSucceeded: row ? row.status === 'ready' : null,
        nextRefreshAt: isConnected ? iso(row?.next_due ?? at) : null,
        periodId: current?.periodId ?? null, wins: current?.wins ?? null, resetsAt: current?.resetsAt ?? null,
        nextRequiredWins: current?.nextRequiredWins ?? null, milestones: current ? enrich(current.milestones, species) : [] }];
    }));
    const statuses = Object.values(data).map(track => track.status);
    const status = statuses.every(value => value === statuses[0]) ? statuses[0]
      : available ? 'partial' : statuses.includes('pending') ? 'pending' : 'unavailable';
    const next = isConnected ? Math.min(...rows.map(({ row }) => row?.next_due ?? at)) : null;
    return { schemaVersion: 1, interpretationVersion: 1, provider: 'miscrits', accountRef: 'owner',
      canonicalGameId: 'steam-3628960', status, refreshMode: 'on-request',
      requestRefreshIntervalSeconds: refreshMs / 1000, nextRefreshAt: iso(next),
      refreshDue: next !== null && next <= at,
      catalog: catalog ? { hash: catalog.hash, version: catalog.version ?? null, fetchedAt: catalog.fetchedAt ?? null } : null,
      data };
  }

  async function fetchTrack(track, previous) {
    for (let attempt = 0; ; attempt++) {
      const started = now();
      const raw = await authenticated(track.method);
      try { return observation(track, raw, started, now(), previous); }
      catch (error) {
        if (attempt || !['period-mismatch', 'period-expired'].includes(error.code)) throw error;
      }
    }
  }

  function refreshIfDue() {
    if (pending) return pending;
    const state = store.state();
    if (!connected(state) || !readRows(state).some(({ row }) => eligible(row, now()))) return Promise.resolve();
    pending = new Promise(resolve => setImmediate(resolve)).then(() => store.withLock(async () => {
      const current = store.state();
      if (!connected(current) || state.generation !== current.generation) return;
      for (const { track, row } of readRows(current)) {
        if (!eligible(row, now())) continue;
        try {
          const payload = await fetchTrack(track, row?.payload);
          const reset = Date.parse(payload.resetsAt);
          const next = refreshMs ? Math.min(now() + refreshMs, reset) : reset;
          store.publish(track.resource, payload, current.generation, now(), next);
        } catch (error) {
          const at = now();
          const reset = Date.parse(row?.payload?.resetsAt);
          const retry = at + retryMs;
          store.fail(track.resource, current.generation, 'refresh-failed', at, reset > at ? Math.min(retry, reset) : retry);
          log(error);
        }
      }
    })).catch(error => { if (error.code !== 'busy') log(error); }).finally(() => { pending = null; });
    return pending;
  }

  return { read, refreshIfDue };
}

module.exports = { createArena };
