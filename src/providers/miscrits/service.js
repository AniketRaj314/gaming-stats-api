const normalize = require('./normalize');
const collections = require('./collections');
const { createArena } = require('./arena');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { withSnapshotIcons } = require('./icons');
const { withSnapshotSorting } = require('./sorting');
const { ProviderError, safeError } = require('../../shared/providerError');
const fail = code => { throw new ProviderError(code, 'miscrits'); };
const sameUsername = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
function expiry(token) {
  try { const value = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).exp;
    return Number.isSafeInteger(value) ? value * 1000 : 0;
  } catch { return 0; }
}
function createService({ store, client, settings, now = Date.now, report = () => {} }) {
  const refreshMs = settings.refreshMs ?? 300000;
  const collectionsMs = settings.collectionsMs ?? 86400000;
  let backgroundRefresh = null;
  function nextRequestRefresh(state, snapshot) {
    if (!refreshMs || state.status !== 'connected' || !acceptsAccount(state.accountId)) return null;
    if (!snapshot || snapshot.generation !== state.generation) return now();
    // A failed attempt starts the same cooldown as a successful refresh. The
    // persisted timestamps preserve that cooldown across processes and restarts.
    return Math.max(snapshot.success || 0, snapshot.attempted) + refreshMs;
  }
  function acceptsAccount(accountId) {
    return typeof accountId === 'string' && Boolean(accountId) && (!settings.accountId || accountId === settings.accountId);
  }
  function verify(raw, credentials, accountId) {
    if (!acceptsAccount(raw.user_id) || (accountId && raw.user_id !== accountId)
      || !sameUsername(raw.username, credentials.username)) fail('account-mismatch');
  }
  function checkBinding(session) {
    if (!acceptsAccount(session.accountId)) fail('account-mismatch');
  }
  function pair(value, credentials, accountId) {
    if (typeof value?.token !== 'string' || typeof value?.refresh_token !== 'string'
      || expiry(value.token) <= now() || expiry(value.refresh_token) <= now()) fail('invalid-session');
    return { credentials, token: value.token, refreshToken: value.refresh_token, accountId, displayName: null };
  }
  async function rotate(session) {
    const state = store.state();
    checkBinding(session);
    let tokens;
    if (expiry(session.refreshToken) > now() + 60000) {
      try { tokens = await client.refresh(session.credentials, session.refreshToken); }
      catch (error) {
        if (error.code !== 'http-401') throw error;
      }
    }
    if (!tokens) tokens = await client.login(session.credentials);
    const next = pair(tokens, session.credentials, session.accountId);
    store.saveRotated(next, state.generation, state.version);
    return next;
  }
  async function authenticated(method) {
    let session = store.session();
    if (!session) fail('run-miscrits-connect-first');
    checkBinding(session);
    const rotated = expiry(session.token) <= now() + 60000;
    if (rotated) session = await rotate(session);
    let raw;
    try { raw = await client[method](session.token); }
    catch (error) {
      if (error.code !== 'http-401' || rotated) throw error;
      session = await rotate(session);
      raw = await client[method](session.token);
    }
    if (method === 'player') verify(raw, session.credentials, session.accountId);
    return raw;
  }
  async function connectUnlocked(credentials) {
    if (store.state().sealed) fail('disconnect-before-reconnecting');
    if (!credentials || ['username','password','applicationCredential'].some(k => typeof credentials[k] !== 'string' || !credentials[k])
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(credentials.applicationCredential)) fail('invalid-credentials');
    const session = pair(await client.login(credentials), credentials, null);
    const raw = await client.player(session.token);
    verify(raw, credentials);
    session.accountId = raw.user_id;
    store.connect(session);
    return raw;
  }
  async function connect(credentials, { refresh = false } = {}) {
    return store.withLock(async () => {
      const raw = await connectUnlocked(credentials);
      if (!refresh) return { connected: true };
      const state = store.state();
      try { return { connected: true, refreshed: true, ...await refreshCycle(state, raw) }; }
      catch (error) {
        return { connected: true, refreshed: false, error: safeError(error) };
      }
    });
  }
  async function prepareCore(raw, refreshId, fetchedAt, speciesVersion) {
    let cached = store.getCatalog(['species']).get('species')?.payload;
    let species = cached ? normalize.catalog(cached.rows) : null;
    const versionChanged = speciesVersion !== null && speciesVersion !== cached?.version;
    const hasUnknownSpecies = () => Array.isArray(raw.miscrits) &&
      raw.miscrits.some(row => !species.some(s => s.id === row.m));
    async function reload(force) {
      try {
        const next = await client.catalog(cached, force);
        const definitions = normalize.catalog(next.rows);
        const unchanged = cached && isDeepStrictEqual(cached.rows, next.rows);
        // A manifest marker can arrive before the corresponding catalog.
        if (versionChanged && unchanged) fail('catalog-version-pending');
        cached = { ...next, key: 'species',
          version: unchanged ? cached.version ?? null : speciesVersion };
        species = definitions;
        return true;
      } catch (error) {
        if (!cached) throw error;
        try { report('species-catalog:' + safeError(error)); } catch { /* Keep the last good catalog. */ }
        return false;
      }
    }
    if (versionChanged) {
      await reload(true);
    } else {
      let refreshed = true;
      if (!cached || now() - cached.checkedAt >= settings.catalogMs) refreshed = await reload(false);
      if (refreshed && hasUnknownSpecies()) await reload(true);
    }
    const data = normalize.player(raw, species);
    const payload = { ...data, species, families: normalize.families(species, data.miscrits),
      fetchedAt, refreshId, interpretationVersion: 1,
      catalog: { hash: cached.hash, version: cached.version ?? null, fetchedAt: cached.fetchedAt } };
    return { payload, catalog: cached };
  }
  async function prepareDefinitions(refreshId, force, version) {
    const previous = store.get('collections')?.payload;
    if (previous && !force && version !== null && version === previous.definitionCatalog.version
      && now() - Date.parse(previous.fetchedAt) < collectionsMs) {
      return { ...previous, definitionCatalog: { ...previous.definitionCatalog, checkedAt: new Date(now()).toISOString() } };
    }
    const rows = await authenticated('collections');
    const definitions = collections.definitions(rows);
    const fetchedAt = new Date(now()).toISOString();
    return { definitions, fetchedAt, refreshId, interpretationVersion: 1,
      definitionCatalog: { hash: collections.definitionHash(rows), version, fetchedAt, checkedAt: fetchedAt } };
  }
  async function refreshCycle(state, connectedRaw) {
    const refreshId = randomUUID(), startedAt = new Date(now()).toISOString();
    const outcomes = {};
    let raw, inventoryFetchedAt, catalog;
    try {
      raw = connectedRaw ?? await authenticated('player');
      inventoryFetchedAt = new Date(now()).toISOString();
    } catch (error) { outcomes.core = { error }; }
    // Never proceed with additional account reads after an identity/authentication failure.
    const fatal = ['account-mismatch', 'http-401', 'run-miscrits-connect-first', 'connection-changed',
      'credential-integrity-failed', 'invalid-session'].includes(outcomes.core?.error.code);
    let manifest = { speciesVersion: null, collectionVersion: null };
    if (!fatal) {
      try { manifest = await client.manifest(); }
      catch { /* Time-based and unknown-ID checks remain available. */ }
    }
    try {
      if (fatal) throw outcomes.core.error;
      const ids = collections.completionIds(await authenticated('playerCollections'));
      outcomes['player-collections'] = { payload: { completedCollectionIds: ids, refreshId,
        fetchedAt: new Date(now()).toISOString(), interpretationVersion: 1 } };
    } catch (error) { outcomes['player-collections'] = { error }; }
    try {
      if (fatal) throw outcomes.core.error;
      const known = new Set(store.get('collections')?.payload?.definitions.map(row => row.collectionId));
      const force = outcomes['player-collections'].payload?.completedCollectionIds.some(id => !known.has(id));
      outcomes.collections = { payload: await prepareDefinitions(refreshId, force, manifest.collectionVersion) };
    } catch (error) { outcomes.collections = { error }; }
    if (!outcomes.core) {
      try {
        const prepared = await prepareCore(raw, refreshId, inventoryFetchedAt, manifest.speciesVersion);
        outcomes.core = { payload: prepared.payload };
        catalog = prepared.catalog;
      } catch (error) { outcomes.core = { error }; }
    }
    store.publishRefresh(outcomes, state.generation, { refreshId, startedAt, finished: now() }, catalog);
    for (const [resource, outcome] of Object.entries(outcomes)) {
      if (resource !== 'core' && outcome.error) {
        try { report(resource + ':' + safeError(outcome.error)); } catch { /* Reporting must not invalidate saved data. */ }
      }
    }
    if (outcomes.core.error) throw outcomes.core.error;
    const failedComponents = Object.entries(outcomes).filter(([, result]) => result.error).map(([name]) => name);
    return { ok: failedComponents.length === 0, partial: failedComponents.length > 0, failedComponents,
      refreshId, fetchedAt: inventoryFetchedAt, playerMiscritCount: outcomes.core.payload.miscrits.length };
  }
  async function run({ onlyIfDue = false } = {}) {
    return store.withLock(async () => {
      const state = store.state();
      if (onlyIfDue) {
        // Recheck under the shared worker lock: another process may have just
        // refreshed the snapshot after the request decided it was due.
        const next = nextRequestRefresh(state, store.get('refresh') || store.get('core'));
        if (next === null || next > now()) return { skipped: true };
      }
      const session = store.session();
      if (!session) fail('run-miscrits-connect-first');
      checkBinding(session);
      return refreshCycle(state);
    });
  }
  function refreshIfDue() {
    if (backgroundRefresh) return backgroundRefresh;
    const next = nextRequestRefresh(store.state(), store.get('refresh') || store.get('core'));
    if (next === null || next > now()) return Promise.resolve({ skipped: true });
    // Start after the cached HTTP response has been constructed. No timer polls
    // the upstream service when nobody requests data.
    backgroundRefresh = new Promise(resolve => setImmediate(resolve))
      .then(() => run({ onlyIfDue: true }))
      .catch(error => {
        if (error.code === 'busy') return { skipped: true };
        try { report(safeError(error)); } catch { /* Logging must not reject a background task. */ }
        return { ok: false, error: safeError(error) };
      })
      .finally(() => { backgroundRefresh = null; });
    return backgroundRefresh;
  }
  function read(resource = 'core') {
    const state = store.state(), observations = store.readRefresh();
    const snapshot = observations[resource];
    const next = nextRequestRefresh(state, observations.refresh || observations.core);
    const base = { schemaVersion: 1, provider: 'miscrits', accountRef: 'owner', canonicalGameId: 'steam-3628960',
      status: 'pending', fetchedAt: null, lastAttemptAt: snapshot ? new Date(snapshot.attempted).toISOString() : null,
      nextRefreshAt: next === null ? null : new Date(next).toISOString(),
      refreshMode: refreshMs ? 'startup-request-and-manual' : 'startup-and-manual',
      requestRefreshIntervalSeconds: refreshMs / 1000, refreshDue: next !== null && next <= now() };
    if (state.status !== 'connected' || !acceptsAccount(state.accountId)) return { ...base, status: 'unavailable' };
    const valid = row => row?.generation === state.generation ? row : null;
    const metadata = row => {
      row = valid(row);
      const available = Boolean(row?.payload);
      return { status: !available ? (row?.failures ? 'unavailable' : 'pending')
        : row.status !== 'ready' || now() - row.success >= settings.staleMs ? 'stale' : 'ready',
      fetchedAt: row?.payload?.fetchedAt ?? null, refreshId: row?.payload?.refreshId ?? null,
      lastAttemptAt: row ? new Date(row.attempted).toISOString() : null,
      lastAttemptSucceeded: row ? row.status === 'ready' : null };
    };
    const components = { inventory: metadata(observations.core),
      collectionDefinitions: metadata(observations.collections), collectionProgress: metadata(observations['player-collections']) };
    const sync = { ...(valid(observations.refresh)?.payload ?? { refreshId: null, startedAt: null, finishedAt: null, atomic: false }), components };
    const envelope = { ...base, ...metadata(snapshot), sync };
    if (!snapshot?.payload || snapshot.generation !== state.generation) {
      return envelope;
    }
    const definitions = valid(observations.collections)?.payload;
    let data = snapshot.payload;
    if (resource === 'core') data = withSnapshotSorting(withSnapshotIcons(data));
    if (resource === 'player-collections') {
      data = collections.progress(data.completedCollectionIds, definitions);
      if (components.collectionDefinitions.status !== 'ready') envelope.status = 'stale';
    }
    return { ...envelope, interpretationVersion: snapshot.payload.interpretationVersion,
      ...(resource === 'core' ? { catalog: snapshot.payload.catalog } : { definitionCatalog: definitions?.definitionCatalog ?? null }), data };
  }
  const arena = createArena({ store, authenticated, acceptsAccount, now, report, refreshMs });
  return { connect, run, read, refreshIfDue, arena,
    disconnect: () => store.withLock(async () => { store.disconnect(); return { disconnected: true, remoteRevoked: false }; }) };
}
module.exports = { createService, expiry };
