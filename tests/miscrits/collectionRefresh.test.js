const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const request = require('supertest');
const { MiscritsStore } = require('../../src/providers/miscrits/store');
const { createService } = require('../../src/providers/miscrits/service');
const { createApp } = require('../../src/app');
const { config } = require('../../src/providers/miscrits/config');
const { ProviderError } = require('../../src/shared/providerError');
const f = require('./fixtures');
const initial = Date.parse('2026-12-06T00:00:00Z');
const jwt = expiry => 'h.' + Buffer.from(JSON.stringify({ exp: expiry / 1000 })).toString('base64url') + '.s';
let dir, store, service, settings, client, now;
const credentials = { username: 'owner', password: 'synthetic-password', applicationCredential: 'YXBw' };
beforeEach(async () => {
  now = initial; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miscrits-collections-'));
  store = new MiscritsStore(dir, Buffer.alloc(32, 1));
  settings = { refreshMs: 300000, staleMs: 86400000, catalogMs: 86400000, collectionsMs: 86400000 };
  client = { ...f.collectionClient(),
    login: jest.fn().mockImplementation(async () => ({ token: jwt(now + 7200000), refresh_token: jwt(now + 86400000) })),
    refresh: jest.fn().mockResolvedValue({ token: jwt(initial + 172800000), refresh_token: jwt(initial + 259200000) }),
    player: jest.fn().mockResolvedValue(f.player()),
    catalog: jest.fn().mockResolvedValue({ rows: [f.species()], hash: 'species-hash', version: null,
      checkedAt: now, fetchedAt: new Date(now).toISOString() }) };
  service = createService({ store, client, settings, now: () => now });
  await service.connect(credentials, { refresh: true });
});
afterEach(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const read = () => service.read('player-collections');
const app = () => createApp({ validKeys: ['test'], miscritsService: service, trackedUsernames: [] });
const get = (server, route) => request(server).get('/custom/miscrits' + route).set('X-API-Key', 'test');
test('separate RPCs have distinct observation timestamps with the same refresh ID', async () => {
  now += 300000;
  client.player.mockImplementation(async () => { now += 10; return f.player(); });
  client.playerCollections.mockImplementation(async () => { now += 20; return [1]; });
  await service.run();
  const inventory = service.read(), completion = read();
  expect(inventory.refreshId).toBe(completion.refreshId);
  expect(Date.parse(completion.fetchedAt) - Date.parse(inventory.fetchedAt)).toBe(20);
  expect(completion.sync).toMatchObject({ refreshId: completion.refreshId, atomic: false,
    components: { inventory: { refreshId: inventory.refreshId }, collectionProgress: { refreshId: completion.refreshId } } });
});
test('version changes and TTL expiration discover new definitions; cached definitions keep their fetch timestamp', async () => {
  const old = service.read('collections'); now += 300000;
  await service.run();
  expect(client.collections).toHaveBeenCalledTimes(1);
  expect(service.read('collections').fetchedAt).toBe(old.fetchedAt);
  expect(service.read('collections').definitionCatalog.checkedAt).not.toBe(old.definitionCatalog.checkedAt);
  client.manifest.mockResolvedValue({ speciesVersion: null, collectionVersion: 2 });
  client.collections.mockResolvedValue([f.collection(), f.collection({ i: 2, m: [4, 4] })]);
  now += 300000; await service.run();
  expect(read().data.collections).toEqual([{ collectionId: 1, completed: true }, { collectionId: 2, completed: false }]);
  expect(read().definitionCatalog).toMatchObject({ version: 2 });
  expect(read().definitionCatalog.hash).not.toBe(old.definitionCatalog.hash);
  now += 86400000; await service.run();
  expect(client.collections).toHaveBeenCalledTimes(3);
});
test('an unknown completed ID forces one definitions read, preserves unresolved IDs and pins the joined hash', async () => {
  client.playerCollections.mockResolvedValue([1, 9, 99]);
  client.collections.mockResolvedValue([f.collection(), f.collection({ i: 9 })]);
  now += 300000; await service.run();
  expect(client.collections).toHaveBeenCalledTimes(2);
  expect(read().data).toMatchObject({ completedCollectionIds: [1, 9, 99], unresolvedCompletedCollectionIds: [99],
    collections: [{ collectionId: 1, completed: true }, { collectionId: 9, completed: true }] });
  expect(read().definitionCatalog.hash).toBe(service.read('collections').definitionCatalog.hash);
});
test('marker failures fall back to validated definitions with a hash and no invented version', async () => {
  client.manifest.mockRejectedValue(new Error('offline'));
  now += 300000; await service.run();
  expect(service.read('collections')).toMatchObject({ status: 'ready', definitionCatalog: { version: null } });
  expect(client.collections).toHaveBeenCalledTimes(2);
});
test('successful empty progress replaces completed IDs regardless of owned inventory', async () => {
  client.playerCollections.mockResolvedValue([]); now += 300000; await service.run();
  expect(read()).toMatchObject({ status: 'ready', lastAttemptSucceeded: true,
    data: { completedCollectionIds: [], collections: [{ collectionId: 1, completed: false }] } });
  expect(service.read().data.miscrits).toHaveLength(1);
});
test.each([null, {}, ['1'], [1, 1]])('malformed progress %j preserves last good IDs, timestamp and refresh ID', async invalid => {
  const previous = read(); now += 300000; client.playerCollections.mockResolvedValue(invalid);
  expect(await service.run()).toMatchObject({ ok: false, partial: true, failedComponents: ['player-collections'] });
  expect(read()).toMatchObject({ status: 'stale', lastAttemptSucceeded: false, fetchedAt: previous.fetchedAt,
    refreshId: previous.refreshId, data: { completedCollectionIds: [1] } });
  expect(service.read().status).toBe('ready');
  expect(service.read().refreshId).not.toBe(read().refreshId);
});
test('inventory failure retains old inventory while valid completion progresses, with shared persistent cooldown', async () => {
  const previous = service.read(); now += 300000;
  client.player.mockRejectedValue(new ProviderError('http-503', 'miscrits'));
  client.playerCollections.mockResolvedValue([]);
  await expect(service.run()).rejects.toThrow('http-503');
  expect(service.read()).toMatchObject({ status: 'stale', fetchedAt: previous.fetchedAt, refreshId: previous.refreshId });
  expect(read()).toMatchObject({ status: 'ready', data: { completedCollectionIds: [] } });
  expect(read().refreshId).not.toBe(service.read().refreshId);
  const restarted = createService({ store, client, settings, now: () => now });
  expect(await restarted.refreshIfDue()).toEqual({ skipped: true });
});
test('definitions failure retains previous definitions while completion remains independently usable', async () => {
  const old = service.read('collections'); now += 300000;
  client.manifest.mockResolvedValue({ speciesVersion: null, collectionVersion: 2 });
  client.collections.mockResolvedValue([f.collection({ m: ['invalid'] })]);
  client.playerCollections.mockResolvedValue([1, 99]);
  expect(await service.run()).toMatchObject({ ok: false });
  expect(service.read('collections')).toMatchObject({ status: 'stale', fetchedAt: old.fetchedAt });
  expect(read()).toMatchObject({ status: 'stale', data: { completedCollectionIds: [1, 99], unresolvedCompletedCollectionIds: [99] },
    sync: { components: { collectionProgress: { status: 'ready', lastAttemptSucceeded: true },
      collectionDefinitions: { status: 'stale', lastAttemptSucceeded: false } } } });
  expect(read().definitionCatalog.hash).toBe(old.definitionCatalog.hash);
});
test('missing definitions do not hide authoritative completion IDs; missing progress returns 503 instead of empty', async () => {
  store.publicDb.prepare('DELETE FROM snapshots WHERE resource=?').run('collections');
  expect(read()).toMatchObject({ status: 'stale', definitionCatalog: null,
    data: { completedCollectionIds: [1], collections: null, unresolvedCompletedCollectionIds: [1] } });
  store.publicDb.prepare('DELETE FROM snapshots WHERE resource=?').run('player-collections');
  const response = await get(app(), '/player/collections');
  expect(response.status).toBe(503); expect(response.body).not.toHaveProperty('data');
  expect(response.body.sync.components.collectionProgress.status).toBe('pending');
});
test('mixed concurrent endpoint requests reuse one in-flight refresh and return before RPCs complete', async () => {
  now += 300000; let release;
  client.playerCollections.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const server = app();
  const responses = await Promise.all(['/collections', '/player/collections', '/player/miscrits', '/player/team']
    .map(route => get(server, route).timeout({ response: 1000, deadline: 1500 })));
  try {
    expect(responses.every(r => r.status === 200 && r.body.refreshDue)).toBe(true);
    expect(client.playerCollections).toHaveBeenCalledTimes(2);
  } finally {
    const pending = service.refreshIfDue(); release([]); await pending;
  }
  expect((await get(server, '/player/collections')).body.data.completedCollectionIds).toEqual([]);
  expect(client.playerCollections).toHaveBeenCalledTimes(2);
});
test('new endpoints enforce auth and parameter validation and never expose game credentials', async () => {
  const server = app();
  for (const route of ['/collections', '/player/collections']) {
    expect((await request(server).get('/custom/miscrits' + route)).status).toBe(401);
    expect((await get(server, route + '?refresh=true')).status).toBe(400);
    expect((await request(server).post('/custom/miscrits' + route).set('X-API-Key', 'test')).status).toBe(404);
    const r = await get(server, route);
    expect(r.status).toBe(200); expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.text).not.toContain('synthetic-password'); expect(r.text).not.toContain('owner-id');
  }
});
test('identity mismatch stops subsequent collection reads and retains only the old snapshots', async () => {
  client.player.mockResolvedValue(f.player({ user_id: 'wrong-owner' }));
  const old = read(); now += 300000;
  await expect(service.run()).rejects.toThrow('account-mismatch');
  expect(client.playerCollections).toHaveBeenCalledTimes(1);
  expect(read()).toMatchObject({ status: 'stale', refreshId: old.refreshId });
});
test('collection 401 retries once using the rotated session without exposing authentication', async () => {
  client.playerCollections.mockRejectedValueOnce(new ProviderError('http-401', 'miscrits'));
  now += 300000; await service.run();
  expect(client.refresh).toHaveBeenCalledTimes(1);
  expect(client.playerCollections).toHaveBeenCalledTimes(3);
  expect(read().status).toBe('ready');
});
test('failure during local publication rolls back all component and refresh records', async () => {
  const previous = store.readRefresh(); now += 300000;
  const publish = store.publish.bind(store);
  jest.spyOn(store, 'publish').mockImplementation((resource, ...args) => {
    if (resource === 'refresh') throw new Error('disk-failed');
    return publish(resource, ...args);
  });
  await expect(service.run()).rejects.toThrow('disk-failed');
  expect(store.readRefresh()).toEqual(previous);
});
test('collection cache TTL is configurable and validated', () => {
  expect(config({}).collectionsMs).toBe(86400000);
  expect(config({ MISCRITS_COLLECTIONS_HOURS: '2' }).collectionsMs).toBe(7200000);
  for (const value of ['0', '-1', 'NaN', '721']) expect(() => config({ MISCRITS_COLLECTIONS_HOURS: value })).toThrow();
});
