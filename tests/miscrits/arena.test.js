const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../../src/app');
const { createService } = require('../../src/providers/miscrits/service');
const { MiscritsStore } = require('../../src/providers/miscrits/store');
const { ProviderError } = require('../../src/shared/providerError');
const f = require('./fixtures');

const start = Date.parse('2026-11-07T00:00:00Z');
const token = 'h.' + Buffer.from(JSON.stringify({ exp: start / 1000 + 86400 })).toString('base64url') + '.s';
const prize = (id, rarity, element) => ({ currency: 'miscrit', data: { id, rarity, element } });
const currency = (type, amount) => ({ currency: type, amount });
const daily = (period, wins, reward, seconds = 40303.234, yesterday = 766) => ({
  info: { stats: { da_day: period, da_daily_wins: wins }, time_left: seconds,
    rewards: { 1: currency('gems', 3), 3: currency('platinum', 5), 5: reward, day: period, yesterday } },
  team: ['private'], bots: ['private'],
});
const weekly = (period, wins, first, second, seconds = 126703.364) => ({
  info: { stats: { ba_current_week: period, ba_weekly_wins: wins, ba_wins: 9999, ba_losses: 999 },
    rewards: { 5: currency('platinum', 10), 10: currency('gems', 5), 15: first, 20: currency('gems', 10),
      25: currency('platinum', 20), 30: currency('gems', 15), 35: second, week: period }, time_left: seconds },
});
const rotations = [
  [daily(20765, 0, prize(388, 'Rare', 'Water')),
    weekly(2965, 0, prize(669, 'Epic', 'Nature'), prize(690, 'Exotic', 'Earth'))],
  [daily(20779, 0, prize(201, 'Epic', 'WaterWind'), 44937.558, 694),
    weekly(2967, 0, prize(68, 'Epic', 'Wind'), prize(476, 'Exotic', 'FireLightning'), 131886.34100000001)],
];
const credentials = { username: 'owner', password: 'synthetic-password', applicationCredential: 'YXBwOg==' };
let dir, store, client, service, app, at;
const settings = { accountId: 'owner-id', refreshMs: 300000, catalogMs: 86400000, staleMs: 86400000 };
const arenaPath = '/custom/miscrits/player/arena-rewards';
const get = (suffix = '') => request(app).get(arenaPath + suffix).set('X-API-Key', 'test');
const date = value => new Date(value).toISOString();
const ids = track => track.milestones.filter(tier => tier.reward.type === 'miscrit').map(tier => tier.reward.miscritId);

beforeEach(async () => {
  at = start;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miscrits-arena-'));
  store = new MiscritsStore(dir, Buffer.alloc(32, 1));
  client = { ...f.collectionClient(), player: jest.fn().mockResolvedValue(f.player()),
    login: jest.fn().mockResolvedValue({ token, refresh_token: token }),
    dailyArena: jest.fn().mockResolvedValue(rotations[0][0]),
    battleArena: jest.fn().mockResolvedValue(rotations[0][1]),
    catalog: jest.fn().mockResolvedValue({ rows: [f.species(), f.species(388, 'Test Fish')],
      hash: 'catalog', checkedAt: start }) };
  service = createService({ store, client, settings, now: () => at });
  await service.connect(credentials, { refresh: true });
  app = createApp({ validKeys: ['test'], miscritsService: service, trackedUsernames: [] });
});
afterEach(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('replays both historical reward lineups in numeric order with exact species IDs', async () => {
  const expected = [[[388], [669, 690]], [[201], [68, 476]]];
  for (const [index, [dailyRaw, weeklyRaw]] of rotations.entries()) {
    at = start + index * 300000;
    client.dailyArena.mockResolvedValue(dailyRaw);
    client.battleArena.mockResolvedValue(weeklyRaw);
    await service.arena.refreshIfDue();
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    const { daily: d, weekly: w } = response.body.data;
    expect([ids(d), ids(w)]).toEqual(expected[index]);
    expect(d.milestones.map(tier => tier.requiredWins)).toEqual([1, 3, 5]);
    expect(w.milestones.map(tier => tier.requiredWins)).toEqual([5, 10, 15, 20, 25, 30, 35]);
    expect(d).toMatchObject({ wins: 0, nextRequiredWins: 1, resetsAt: date(at + Math.floor(dailyRaw.info.time_left * 1000)) });
    expect(w).toMatchObject({ wins: 0, nextRequiredWins: 5, resetsAt: date(at + Math.floor(weeklyRaw.info.time_left * 1000)) });
    expect(response.text).not.toMatch(/private|yesterday|ba_wins|claimed/);
    const reward = d.milestones.at(-1).reward;
    if (!index) expect(reward).toMatchObject({ name: 'Test Fish', artwork: {
      backUrl: 'https://cdn.worldofmiscrits.com/miscrits/test_fish_back.png',
      avatarUrl: 'https://cdn.worldofmiscrits.com/avatars/test_fish_avatar.png' } });
    else expect(reward).toMatchObject({ name: null, artwork: null, element: 'WaterWind' });
  }
});

test('computes exact, remaining and above-final wins and keeps safe unknown rewards', async () => {
  const raw = daily(100, 3, prize(201, 'Epic', 'WaterWind'));
  delete raw.info.rewards[5];
  raw.info.rewards[7] = { currency: 'item', amount: 2, data: { id: 'ticket', private: 'omit' } };
  client.dailyArena.mockResolvedValue(raw);
  client.battleArena.mockResolvedValue(weekly(100, 40, prize(669, 'Epic', 'Nature'), prize(690, 'Exotic', 'Earth')));
  await service.arena.refreshIfDue();
  const { daily: d, weekly: w } = service.arena.read().data;
  expect(d).toMatchObject({ nextRequiredWins: 7, milestones: [
    { requiredWins: 1, reached: true, winsRemaining: 0 },
    { requiredWins: 3, reached: true, winsRemaining: 0 },
    { requiredWins: 7, reached: false, winsRemaining: 4, reward: { type: 'item', amount: 2, id: 'ticket' } },
  ] });
  expect(d.milestones[2].reward).toEqual({ type: 'item', amount: 2, id: 'ticket' });
  expect(w.wins).toBe(40);
  expect(w.nextRequiredWins).toBeNull();
  expect(w.milestones.every(tier => tier.reached && tier.winsRemaining === 0)).toBe(true);
});

test('caps freshness at each reset, refuses the previous lineup and recovers independently', async () => {
  client.dailyArena.mockResolvedValue(daily(1, 3, prize(388, 'Rare', 'Water'), 5));
  await service.arena.refreshIfDue();
  const initial = service.arena.read().data;
  at += 4999;
  expect(service.arena.read().data.daily).toEqual(initial.daily);
  at++;
  expect(service.arena.read().data.daily).toMatchObject({ status: 'unavailable', periodId: null, wins: null, milestones: [] });
  await service.arena.refreshIfDue();
  expect(client.dailyArena).toHaveBeenCalledTimes(3);
  expect(client.battleArena).toHaveBeenCalledTimes(1);
  expect(service.arena.read()).toMatchObject({ status: 'partial', refreshDue: false });
  at += 60000;
  client.dailyArena.mockResolvedValue(daily(2, 0, prize(201, 'Epic', 'WaterWind')));
  await service.arena.refreshIfDue();
  expect(service.arena.read().data.daily).toMatchObject({ status: 'ready', periodId: 2, wins: 0 });
  expect(service.arena.read().data.weekly.refreshId).toBe(initial.weekly.refreshId);
});

test('coalesces authorized requests and keeps a good period through a one-track outage', async () => {
  const unauthenticated = await request(app).get(arenaPath);
  expect(unauthenticated.status).toBe(401);
  expect((await get('?force=1')).status).toBe(400);
  await request(app).get('/custom/miscrits/player').set('X-API-Key', 'test');
  expect(client.dailyArena).not.toHaveBeenCalled();
  let release;
  client.dailyArena.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const pending = await Promise.all(Array.from({ length: 4 }, () => get()));
  expect(pending.every(result => result.status === 503 && result.body.status === 'pending')).toBe(true);
  expect(client.dailyArena).toHaveBeenCalledTimes(1);
  release(rotations[0][0]);
  await service.arena.refreshIfDue();
  const good = service.arena.read().data.daily;
  at += 300000;
  client.dailyArena.mockRejectedValue(new ProviderError('http-503', 'miscrits'));
  await service.arena.refreshIfDue();
  expect(service.arena.read()).toMatchObject({ status: 'partial', data: {
    daily: { ...good, status: 'stale', lastAttemptAt: date(at), lastAttemptSucceeded: false,
      nextRefreshAt: date(at + 60000) }, weekly: { status: 'ready' },
  } });
  expect(service.read().status).toBe('ready');
});

test('retries a mismatched period once and hides a mismatched or malformed first observation', async () => {
  const mismatched = daily(1, 3, prize(388, 'Rare', 'Water'));
  mismatched.info.stats.da_day = 0;
  client.dailyArena.mockResolvedValueOnce(mismatched);
  const invalid = weekly(1, undefined, prize(669, 'Epic', 'Nature'), prize(690, 'Exotic', 'Earth'), -10);
  client.battleArena.mockResolvedValue(invalid);
  await service.arena.refreshIfDue();
  expect(client.dailyArena).toHaveBeenCalledTimes(2);
  expect(client.battleArena).toHaveBeenCalledTimes(1);
  expect(service.arena.read()).toMatchObject({ status: 'partial', data: {
    daily: { status: 'ready' }, weekly: { status: 'unavailable', wins: null, lastAttemptSucceeded: false },
  } });
  at += 60000;
  client.battleArena.mockRejectedValue(new ProviderError('http-503', 'miscrits'));
  await service.arena.refreshIfDue();
  expect(client.battleArena).toHaveBeenCalledTimes(2);
  expect(service.arena.read().data.weekly).toMatchObject({ status: 'unavailable', milestones: [] });
});

test('does not expose cached arena data to a different configured account', async () => {
  await service.arena.refreshIfDue();
  const different = createService({ store, client, settings: { ...settings, accountId: 'different' }, now: () => at });
  await different.arena.refreshIfDue();
  expect(different.arena.read()).toMatchObject({ status: 'unavailable', refreshDue: false,
    data: { daily: { fetchedAt: null, milestones: [] }, weekly: { fetchedAt: null, milestones: [] } } });
  expect(client.dailyArena).toHaveBeenCalledTimes(1);
});
