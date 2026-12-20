const { createClient, json } = require('../../src/providers/miscrits/client');
const response = body => ({status:200,headers:{'content-type':'application/json'},text:JSON.stringify(body)});
test('encodes only RPC parameters twice and uses verified auth/refresh paths', async () => {
  const transport=jest.fn().mockResolvedValue(response({payload:JSON.stringify({success:true,data:JSON.stringify({miscrits:[]})})}));
  const c=createClient({transport});
  await c.player('access');
  expect(transport.mock.calls[0][0]).toBe('https://worldofmiscrits.com/v2/rpc/get_player');
  expect(transport.mock.calls[0][1].body).toBe('"{}"');
  await c.login({username:'user name',password:'secret',applicationCredential:'app'});
  expect(transport.mock.calls[1][0]).toContain('create=false&username=user%20name');
  expect(JSON.parse(transport.mock.calls[1][1].body)).toEqual({email:'',password:'secret'});
  await c.refresh({applicationCredential:'app'},'refresh');
  expect(transport.mock.calls[2][0]).toBe('https://worldofmiscrits.com/v2/account/session/refresh');
  expect(JSON.parse(transport.mock.calls[2][1].body)).toEqual({token:'refresh'});
});
test('rejects HTTP and nested failures without echoing response bodies', async () => {
  expect(()=>json({status:403,headers:{},text:'secret challenge'})).toThrow('http-403');
  expect(()=>json({status:200,headers:{'content-type':'text/html'},text:'secret'})).toThrow('non-json-response');
  const client=createClient({transport:jest.fn().mockResolvedValue(response({payload:JSON.stringify({success:false,error:'private'})}))});
  await expect(client.player('token')).rejects.toThrow('invalid-player-payload');
});
test('catalog honors conditional requests and a forced unknown-ID refresh', async () => {
  const transport=jest.fn().mockResolvedValueOnce({status:304,headers:{},text:''}).mockResolvedValue(response([]));
  const client=createClient({transport});const previous={etag:'etag',rows:[1],hash:'hash'};
  expect((await client.catalog(previous)).rows).toEqual([1]);
  await client.catalog(previous,true);
  expect(transport.mock.calls[0][1].headers).toEqual({'If-None-Match':'etag'});
  expect(transport.mock.calls[1][1].headers).toEqual({ 'Cache-Control': 'no-cache' });
});
test('exposes only fixed collection reads with nested RPC decoding and a public version marker', async () => {
  const transport = jest.fn().mockResolvedValueOnce(response({ payload: JSON.stringify({ success: true, data: '[]' }) }))
    .mockResolvedValueOnce(response({ payload: JSON.stringify({ success: true, data: '[1,2]' }) }))
    .mockResolvedValueOnce(response({ 'collections.json': 14, 'miscrits.json': 206 }));
  const client = createClient({ transport });
  expect(await client.collections('access')).toEqual([]);
  expect(await client.playerCollections('access')).toEqual([1, 2]);
  expect(await client.manifest()).toEqual({ collectionVersion: 14, speciesVersion: 206 });
  expect(transport.mock.calls.map(([url]) => url)).toEqual([
    'https://worldofmiscrits.com/v2/rpc/get_collections',
    'https://worldofmiscrits.com/v2/rpc/get_player_collections',
    'https://cdn.worldofmiscrits.com/cache.json']);
  for (const [, options] of transport.mock.calls.slice(0, 2)) {
    expect(options).toMatchObject({ method: 'POST', body: '"{}"', headers: { Authorization: 'Bearer access' } });
  }
  expect(transport.mock.calls[2][1]).toEqual({ headers: { 'Cache-Control': 'no-cache' } });
  expect(client).not.toHaveProperty('rpc');
});
test.each([{}, {success:false,data:'[]'}, {success:true,data:null}, {success:true,data:'null'},
  {success:true,data:'{}'}, {success:true,data:'not-json'}])('does not turn invalid RPC data into empty completion %j', payload => {
  const client = createClient({ transport: jest.fn().mockResolvedValue(response({ payload: JSON.stringify(payload) })) });
  return expect(client.playerCollections('token')).rejects.toThrow('invalid-player-collections-payload');
});

test('reads fixed Daily and Battle Arena RPCs and rejects application failure', async () => {
  const payload = { info: { stats: {}, rewards: {}, time_left: 10 }, team: ['omitted by normalization'] };
  const transport = jest.fn()
    .mockResolvedValueOnce(response({ payload: JSON.stringify({ success: true, data: JSON.stringify(payload) }) }))
    .mockResolvedValueOnce(response({ payload: JSON.stringify({ success: false, data: '{}', error: 'private' }) }));
  const client = createClient({ transport });
  await expect(client.dailyArena('access')).resolves.toEqual(payload);
  await expect(client.battleArena('access')).rejects.toThrow('invalid-battle-arena-payload');
  expect(transport.mock.calls.map(([url]) => url)).toEqual([
    'https://worldofmiscrits.com/v2/rpc/get_daily_arena',
    'https://worldofmiscrits.com/v2/rpc/get_battle_arena',
  ]);
  for (const [, options] of transport.mock.calls) {
    expect(options).toMatchObject({ method: 'POST', body: '"{}"', headers: { Authorization: 'Bearer access' } });
  }
});

test('validates species and collection manifest markers independently', async () => {
  const transport = jest.fn()
    .mockResolvedValueOnce(response({ 'miscrits.json': 206, 'collections.json': '14' }))
    .mockResolvedValueOnce(response({ 'miscrits.json': -1, 'collections.json': 14 }));
  const client = createClient({ transport });
  await expect(client.manifest()).resolves.toEqual({ speciesVersion: 206, collectionVersion: null });
  await expect(client.manifest()).resolves.toEqual({ speciesVersion: null, collectionVersion: 14 });
});
