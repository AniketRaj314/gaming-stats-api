const request = require('supertest');
const { createApp } = require('../src/app');
const { version } = require('../package.json');

test('public provider docs require no credentials or snapshot/upstream access', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('No network allowed'));
  const service = { read: jest.fn(() => { throw new Error('No snapshot access allowed'); }), game: jest.fn() };
  try {
    const app = createApp({ validKeys: ['test-read-key'], psnService: service, miscritsService: service });
    for (const route of ['/', '/docs', '/llms.txt', '/aggregate', '/aggregate/docs', '/aggregate/llms.txt', '/psn', '/psn/', '/psn/docs', '/psn/llms.txt', '/steam', '/steam/docs', '/steam/llms.txt', '/epic', '/epic/docs', '/epic/llms.txt', '/playnite', '/playnite/docs', '/playnite/llms.txt']) {
      const res = await request(app).get(route);
      expect(res.status).toBe(200);
      expect(res.text).toContain(version);
      expect(res.headers['content-type']).toContain(route.endsWith('.txt') ? 'text/plain' : 'text/html');
      expect(res.text).not.toContain('test-read-key');
    }
    for (const route of ['/psn/library', '/psn/summary', '/psn/presence', '/psn/games/PPSA12345_00']) {
      expect((await request(app).get(route)).status).toBe(401);
    }
    for (const route of ['/steam/profile', '/steam/library', '/steam/recent', '/steam/badges', '/steam/games/570']) {
      expect((await request(app).get(route)).status).toBe(401);
    }
    for (const route of ['/epic/library', '/epic/games/' + 'E'.repeat(43)]) {
      expect((await request(app).get(route)).status).toBe(401);
    }
    for (const route of ['/playnite/library', '/playnite/presence', '/playnite/games/a85aec7d-447d-4c0c-9506-f8b27c2ad310', '/playnite/assets/' + 'a'.repeat(64)]) {
      expect((await request(app).get(route)).status).toBe(401);
    }
    for (const route of ['/aggregate/library', '/aggregate/now-playing', '/aggregate/games/example-game']) {
      expect((await request(app).get(route)).status).toBe(401);
    }
    for (const route of ['/custom/miscrits', '/custom/miscrits/docs', '/custom/miscrits/llms.txt']) {
      const res = await request(app).get(route);
      expect(res.status).toBe(200);
      expect(res.text).toContain(version);
      expect(res.text).toContain('playerMiscritId');
      for (const text of ['MISCRITS_USERNAME', 'MISCRITS_PASSWORD', 'MISCRITS_APPLICATION_CREDENTIAL',
        'MISCRITS_ACCOUNT_ID is optional', 'startup-and-manual', 'miscrits:import-application-credential',
        'miscrits:connect:production', 'Guided account setup', 'MISCRITS_REFRESH_MINUTES',
        'elementIconUrl', 'iconUrl', 'accuracy_buff.png', 'Element and ability icons (3.11.0)',
        'Collector missions (3.12.0)', 'completedCollectionIds', 'unresolvedCompletedCollectionIds',
        'MISCRITS_COLLECTIONS_HOURS', 'lastAttemptSucceeded', 'definitionCatalog',
        'Default owned-Miscrit ordering (3.12.1)', 'Unowned families come last',
        'tie-breaker is an API choice', 'There are no server-side filters',
        'requestRefreshIntervalSeconds', 'refreshDue', 'startup-request-and-manual',
        '/player/arena-rewards', 'Arena rewards (3.13.0)', 'winsRemaining', 'resetsAt']) {
        expect(res.text).toContain(text);
      }
    }
    expect((await request(app).get('/custom/miscrits/player')).status).toBe(401);
    expect(service.read).not.toHaveBeenCalled();
    expect(service.game).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  } finally { fetchMock.mockRestore(); }
});

test('Aggregate guides cover identity, overlap, concurrent sessions, and frontend behavior', async () => {
  const app = createApp();
  for (const route of ['/aggregate/docs', '/aggregate/llms.txt']) {
    const res = await request(app).get(route);
    for (const text of ['/aggregate/library', '/aggregate/now-playing', '/aggregate/games/:canonicalGameId',
      'sessions', 'primarySource', 'detectedBy', 'possibleMatches', 'unknown', 'Regional',
      'config/game-identities.json', 'portraitUrl', 'landscapeUrl', 'squareUrl', 'artwork.all',
      'helper mirrors', 'helperFor', 'cosmetic trademark', 'heartbeats alone never produce an online state', 'completionCalculation',
      'Regional PSN', 'Steam achievement', 'PlayStation trophy', 'partial-provider-failure',
      'no-unlock-data', 'genuine square promotional artwork', 'state-aware',
      'Playnite Valorant lifetime includes backlog hours', 'HTTP 401', 'HTTP 503']) {
      expect(res.text).toContain(text);
    }
  }
  const txt = (await request(app).get('/aggregate/llms.txt')).text;
  const examples = [...txt.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]));
  expect(examples).toHaveLength(2);
  expect(examples[0]).toMatchObject({ schemaVersion: 1, provider: 'aggregate', state: 'playing', sessionCount: 2 });
  expect(examples[1].map(item => item.case)).toEqual([
    'steam-only', 'psn-only', 'matched-steam-and-psn', 'partial-provider-failure', 'no-unlock-data',
  ]);
  expect((await request(app).get('/llms.txt')).text).toContain('(/aggregate/llms.txt)');
});

test('Playnite guides cover read, sync, presence, artwork, and security contracts', async () => {
  const app = createApp();
  for (const route of ['/playnite/docs', '/playnite/llms.txt']) {
    const res = await request(app).get(route);
    for (const text of ['/playnite/library', '/playnite/presence', '/playnite/games/:playniteId',
      '/playnite/assets/:assetId', 'X-Playnite-Key', 'PLAYNITE_UPLOAD_KEYS', 'PLAYNITE_PRESENCE_TTL_SECONDS',
      'now-playing', 'content-addressed', 'HTTP 401', 'HTTP 503']) expect(res.text).toContain(text);
  }
  const txt = (await request(app).get('/playnite/llms.txt')).text;
  const examples = [...txt.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]));
  expect(examples).toHaveLength(3);
  expect(examples.every(value => value.schemaVersion === 1 && value.provider === 'playnite')).toBe(true);
  expect((await request(app).get('/llms.txt')).text).toContain('(/playnite/llms.txt)');
});

test('Epic guides share endpoint contracts, setup, examples, and unknown-playtime semantics', async () => {
  const app = createApp();
  for (const route of ['/epic/docs', '/epic/llms.txt']) {
    const res = await request(app).get(route);
    for (const text of ['/epic/library', '/epic/games/:gameId', 'playtimeStatus', 'missingPlaytimeMeans',
      'reconnect-required', 'npm run epic:connect:production', 'ENABLE_EPIC=false', 'GAMING_ENCRYPTION_KEY',
      'private, no-store', 'HTTP 401', 'HTTP 503']) expect(res.text).toContain(text);
  }
  const txt = (await request(app).get('/epic/llms.txt')).text;
  const examples = [...txt.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]));
  expect(examples).toHaveLength(2);
  expect(examples.every(value => value.schemaVersion === 1 && value.provider === 'epic')).toBe(true);
  expect((await request(app).get('/llms.txt')).text).toContain('(/epic/llms.txt)');
});

test('Steam guides share endpoint contracts, setup, examples, and privacy semantics', async () => {
  const app = createApp();
  for (const route of ['/steam/docs', '/steam/llms.txt']) {
    const res = await request(app).get(route);
    for (const text of ['/steam/profile', '/steam/library', '/steam/recent', '/steam/badges', '/steam/games/:appId',
      'globalPercent', 'achievementStatus', 'statsStatus', 'currentPlayersStatus', 'communityBadgeQuests',
      'playtimeDeckMinutes', 'iconUrl', 'coverUrl', '600×900',
      'STEAM_WEB_API_KEY', 'ENABLE_STEAM=false',
      'private, no-store', 'HTTP 401', 'HTTP 503']) expect(res.text).toContain(text);
  }
  const txt = (await request(app).get('/steam/llms.txt')).text;
  const examples = [...txt.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]));
  expect(examples).toHaveLength(5);
  expect(examples.every(value => value.schemaVersion === 1 && value.provider === 'steam')).toBe(true);
  expect((await request(app).get('/llms.txt')).text).toContain('(/steam/llms.txt)');
});

test('PSN guides share endpoint contracts, examples, and availability semantics', async () => {
  const app = createApp();
  for (const route of ['/psn/docs', '/psn/llms.txt']) {
    const res = await request(app).get(route);
    for (const text of ['/psn/library', '/psn/summary', '/psn/presence', '/psn/games/:titleId',
      'unknownPlatformRecords', 'trophyStatus', 'earnedRate', 'reconnect-required', 'HTTP 401', 'HTTP 503',
      'private, no-store', 'npm run psn:connect:production', 'ENABLE_PSN=false', 'GAMING_ENCRYPTION_KEY']) {
      expect(res.text).toContain(text);
    }
    expect(res.text).not.toContain('```sh\nrailway ssh -- node scripts/psn/cli.js connect');
  }
  const txt = (await request(app).get('/psn/llms.txt')).text;
  const examples = [...txt.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m=>JSON.parse(m[1]));
  expect(examples).toHaveLength(4);
  expect(examples.every(e=>e.schemaVersion===1 && e.provider==='psn')).toBe(true);
  const index = (await request(app).get('/llms.txt')).text;
  expect(index).toContain('(/psn/llms.txt)');
  expect(index).toContain('(/custom/valorant/llms.txt)');
});
