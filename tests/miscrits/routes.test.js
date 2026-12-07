const request=require('supertest');
const {createApp}=require('../../src/app');
const n=require('../../src/providers/miscrits/normalize');
const f=require('./fixtures');
const species=n.catalog([f.species()]);
const data={...n.player(f.player(),species),species};
data.families=n.families(species,data.miscrits);
const read=jest.fn(()=>({schemaVersion:1,provider:'miscrits',status:'ready',data}));
const app=createApp({validKeys:['test'],miscritsService:{read}});
const paths=['/player','/player/snapshot','/player/miscrits','/player/miscrits/101',
 '/player/miscrits/families','/player/team','/miscrits','/miscrits/1'];
test('all core reads are authenticated, cached and sanitized',async()=>{
 for(const path of paths){
  expect((await request(app).get('/custom/miscrits'+path)).status).toBe(401);
  const r=await request(app).get('/custom/miscrits'+path).set('X-API-Key','test');
  expect(r.status).toBe(200);expect(r.headers['cache-control']).toBe('private, no-store');
  expect(r.text).not.toContain('private@example.com');
 }
 expect((await request(app).get('/custom/miscrits/player/team').set('X-API-Key','test')).body.data[0].playerMiscritId).toBe(101);
});
test('handles disabled, missing, malformed and unsupported requests',async()=>{
 expect((await request(createApp({validKeys:['test']})).get('/custom/miscrits/player').set('X-API-Key','test')).status).toBe(503);
 expect((await request(app).get('/custom/miscrits/miscrits/900').set('X-API-Key','test')).status).toBe(404);
 expect((await request(app).get('/custom/miscrits/miscrits/no').set('X-API-Key','test')).status).toBe(400);
 expect((await request(app).get('/custom/miscrits/player?refresh=true').set('X-API-Key','test')).status).toBe(400);
 expect((await request(app).post('/custom/miscrits/refresh').set('X-API-Key','test')).status).toBe(404);
});
test('exposes no owned data in health',async()=>{
 const r=await request(app).get('/custom/miscrits/health');
 expect(r.status).toBe(200);expect(r.body).not.toHaveProperty('data');
});
test.each(['sort=rating','level=35','limit=10','offset=1'])('does not add unsupported filtering or pagination: %s',async query=>{
 const r=await request(app).get('/custom/miscrits/player/miscrits?'+query).set('X-API-Key','test');
 expect(r.status).toBe(400);
});
test('owned and nested copies are sorted while team and source snapshot retain their order',async()=>{
 const defs=n.catalog([f.species(1),f.species(2)]);
 const player=n.player(f.player({miscrits:[f.owned({id:101,l:1}),f.owned({id:102,m:2}),f.owned({id:103})],team_order:[101,102]}),defs);
 const sorted={...player,species:defs,families:n.families(defs,player.miscrits)};
 const local=createApp({validKeys:['test'],miscritsService:{read:()=>({status:'ready',data:sorted})}});
 const get=async path=>(await request(local).get('/custom/miscrits'+path).set('X-API-Key','test')).body.data;
 expect((await get('/player/miscrits')).map(m=>m.playerMiscritId)).toEqual([102,103,101]);
 expect((await get('/player/miscrits/families')).map(m=>m.playerMiscritIds)).toEqual([[102],[103,101]]);
 expect((await get('/player/team')).map(m=>m.playerMiscritId)).toEqual([101,102]);
 expect((await get('/player/snapshot')).miscrits.map(m=>m.id)).toEqual([101,102,103]);
 expect((await get('/miscrits')).map(m=>m.id)).toEqual([1,2]);
});
test('returns element icons consistently in catalog, owned detail, families and active team',async()=>{
 for(const path of ['/miscrits/1','/player/miscrits/101','/player/miscrits/families','/player/team']){
  const r=await request(app).get('/custom/miscrits'+path).set('X-API-Key','test');
  expect(r.status).toBe(200);
  const row=Array.isArray(r.body.data)?r.body.data[0]:r.body.data;
  expect(row.elementIconUrl).toBe('https://worldofmiscrits.com/fire.png');
  if(path==='/miscrits/1') expect(row.abilities[0]).toHaveProperty('iconUrl',null);
 }
});
