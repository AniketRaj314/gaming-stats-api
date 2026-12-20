const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../../src/app');
const { createService } = require('../../src/providers/miscrits/service');
const { MiscritsStore } = require('../../src/providers/miscrits/store');
const { ProviderError } = require('../../src/shared/providerError');
const f = require('./fixtures');

const start = Date.parse('2026-12-20T00:00:00Z');
const interval = 300000;
const settings = { accountId: 'owner-id', refreshMs: interval, staleMs: 86400000, catalogMs: 86400000 };
const credentials = { username: 'owner', password: 'fixture-password', applicationCredential: 'YXBw' };
const token = 'h.' + Buffer.from(JSON.stringify({ exp: (start + 604800000) / 1000 })).toString('base64url') + '.s';
const oldRows = [f.species()];
const newRows = [...oldRows, f.species(793, 'Feemo'), f.species(794, 'Quicoon'),
  f.species(795, 'Batscicle'), f.species(796, 'Mirraith')];
let dir, store, client, service, now, report;
const catalog = (rows, hash) => ({ rows, hash, version: null, checkedAt: now, fetchedAt: new Date(now).toISOString() });
const marker = speciesVersion => ({ speciesVersion, collectionVersion: 1 });
const savedCatalog = () => store.getCatalog(['species']).get('species').payload;
const get = (app, route) => request(app).get('/custom/miscrits' + route).set('X-API-Key', 'test');

beforeEach(async () => {
  now = start;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miscrits-catalog-'));
  store = new MiscritsStore(dir, Buffer.alloc(32, 1));
  client = { ...f.collectionClient(),
    login: jest.fn().mockResolvedValue({ token, refresh_token: token }),
    player: jest.fn().mockResolvedValue(f.player()),
    catalog: jest.fn().mockImplementation(async () => catalog(oldRows, 'old-hash')),
    dailyArena: jest.fn().mockImplementation(async () => ({ info: { stats: { da_day: 1, da_daily_wins: 0 },
      rewards: { day: 1, 5: { currency: 'miscrit', data: { id: 793, rarity: 'Common', element: 'Lightning' } } },
      time_left: 3600 } })),
    battleArena: jest.fn().mockRejectedValue(new ProviderError('http-503', 'miscrits')) };
  client.manifest.mockResolvedValue(marker(205));
  report = jest.fn();
  service = createService({ store, client, settings, now: () => now, report });
  await service.connect(credentials, { refresh: true });
});
afterEach(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('checks a shared manifest each refresh and publishes new species and metadata together', async () => {
  expect(savedCatalog().version).toBe(205);
  expect(client.manifest).toHaveBeenCalledTimes(1);
  now += interval;
  await service.run();
  expect(client.manifest).toHaveBeenCalledTimes(2);
  expect(client.catalog).toHaveBeenCalledTimes(1);
  expect(client.collections).toHaveBeenCalledTimes(1);
  await service.arena.refreshIfDue();
  expect(service.arena.read().data.daily.milestones[0].reward.name).toBeNull();
  client.manifest.mockResolvedValue(marker(206));
  client.catalog.mockImplementation(async () => catalog(newRows, 'new-hash'));
  now += interval;
  const app = createApp({ validKeys: ['test'], miscritsService: service, trackedUsernames: [] });
  // Exercise the actual request-triggered refresh, including the saved response.
  expect((await get(app, '/miscrits')).body.catalog.version).toBe(205);
  await service.refreshIfDue();
  expect(client.manifest).toHaveBeenCalledTimes(3);
  expect(client.catalog).toHaveBeenCalledTimes(2);
  expect(client.catalog.mock.calls[1][1]).toBe(true);
  expect(client.collections).toHaveBeenCalledTimes(1);
  expect(savedCatalog()).toMatchObject({ version: 206, hash: 'new-hash', rows: newRows });
  for (const route of ['/miscrits', '/player/miscrits/families', '/player', '/player/team',
    '/miscrits/793', '/miscrits/794', '/miscrits/795', '/miscrits/796']) {
    const res = await get(app, route);
    expect(res.status).toBe(200);
    expect(res.body.catalog).toMatchObject({ version: 206, hash: 'new-hash' });
    if (route === '/miscrits') expect(res.body.data.map(row => row.id)).toEqual([1, 793, 794, 795, 796]);
    if (route === '/player/miscrits/families') expect(res.body.data.map(row => row.miscritId).sort((a,b) => a-b))
      .toEqual([1, 793, 794, 795, 796]);
  }
  const arena = await get(app, '/player/arena-rewards');
  await service.arena.refreshIfDue();
  expect(arena.body.catalog).toMatchObject({ version: 206, hash: 'new-hash' });
  expect(arena.body.data.daily.milestones[0].reward).toMatchObject({ name: 'Feemo', miscritId: 793 });
  now += interval;
  await service.run();
  expect(client.catalog).toHaveBeenCalledTimes(2);
});

test('an advanced marker with unchanged data keeps the original version and retries after restart', async () => {
  const old = savedCatalog();
  client.manifest.mockResolvedValue(marker(206));
  // Same logical contents under a changed representation/hash.
  client.catalog.mockImplementation(async () => catalog(JSON.parse(JSON.stringify(oldRows)), 'whitespace-hash'));
  now += interval;
  await service.run();
  expect(savedCatalog()).toEqual(old);
  expect(service.read().catalog.version).toBe(205);
  expect(report).toHaveBeenCalledWith('species-catalog:miscrits:catalog-version-pending');
  const restarted = createService({ store, client, settings, now: () => now });
  now += interval;
  client.catalog.mockImplementation(async () => catalog(newRows, 'new-hash'));
  await restarted.run();
  expect(restarted.read().catalog.version).toBe(206);
  expect(restarted.read().data.species).toHaveLength(5);
});

test.each(['network', 'validation'])('preserves a good catalog after %s failure while fresh player data remains usable', async failure => {
  const previous = savedCatalog();
  client.manifest.mockResolvedValue(marker(206));
  client.player.mockResolvedValue(f.player({ gold: 99 }));
  if (failure === 'network') client.catalog.mockRejectedValueOnce(new ProviderError('http-503', 'miscrits'));
  else client.catalog.mockResolvedValueOnce(catalog([], 'bad-hash'));
  now += interval;
  await service.run();
  expect(savedCatalog()).toEqual(previous);
  expect(service.read()).toMatchObject({ catalog: { version: 205, hash: 'old-hash' }, data: { player: { gold: 99 } } });
  now += interval;
  client.catalog.mockImplementation(async () => catalog(newRows, 'new-hash'));
  await service.run();
  expect(service.read().catalog.version).toBe(206);
});

test('the 24-hour fallback still runs when the manifest fails, preserving the version of unchanged content', async () => {
  client.manifest.mockRejectedValue(new Error('offline'));
  now += interval;
  await service.run();
  expect(client.catalog).toHaveBeenCalledTimes(1);
  now = start + settings.catalogMs;
  await service.run();
  expect(client.catalog).toHaveBeenCalledTimes(2);
  expect(client.catalog.mock.calls[1][1]).toBe(false);
  expect(service.read().catalog.version).toBe(205);
});

test('checks a legacy null marker and forces a new catalog before the TTL expires', async () => {
  store.putCatalog([{ ...savedCatalog(), version: null }], now);
  client.manifest.mockResolvedValue(marker(206));
  client.catalog.mockImplementation(async () => catalog(newRows, 'new-hash'));
  now += interval;
  await service.run();
  expect(client.catalog.mock.calls[1][1]).toBe(true);
  expect(service.read().catalog.version).toBe(206);
});

test('unknown owned species still forces a catalog fetch when the manifest is unchanged', async () => {
  client.catalog.mockImplementation(async () => catalog(newRows, 'updated-hash'));
  client.player.mockResolvedValue(f.player({ miscrits: [f.owned({ m: 793 })] }));
  now += interval;
  await service.run();
  expect(client.catalog.mock.calls[1][1]).toBe(true);
  expect(service.read().data.miscrits[0]).toMatchObject({ catalogStatus: 'resolved', baseName: 'Feemo' });
});

test('conditional revalidation preserves original fetch metadata and retries an unsynchronized marker', async () => {
  client.manifest.mockResolvedValue(marker(206));
  const previous = savedCatalog();
  client.catalog.mockImplementation(async cached => ({ ...cached, checkedAt: now }));
  now += interval;
  await service.run();
  expect(savedCatalog()).toEqual(previous);
  now += interval;
  await service.run();
  expect(client.catalog).toHaveBeenCalledTimes(3);
  expect(service.read().catalog).toMatchObject({ version: 205, hash: 'old-hash', fetchedAt: previous.fetchedAt });
});
