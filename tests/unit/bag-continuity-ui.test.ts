import { afterEach, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as client from '../../web/src/api.js';
const context={serverProfileId:client.inventoryProfile,accountId:'fixture',worldGenerationId:'world',dimension:'overworld',connectionEpoch:'c1',bodyEpoch:'b1'};
const equipment={head:null,chest:null,legs:null,feet:null,offhand:null};
function frame(kind:'injured'|'normal',revision='10') {
  const hurt=kind==='injured';
  const observation={mode:'3d',threeDimensional:true,source:'observed-server',freshness:hurt?'unknown':'current',gap:hurt,revision:hurt?'unknown':revision};
  return {context,observation,session:{state:'running',clientState:'ready'},state:'running',paused:false,stopping:false,
    body:{...observation,context,dimension:context.dimension},...(hurt?{}:{inventory:2})};
}
function reply(status:ReturnType<typeof frame>) {
  const revision=status.observation.gap?'11':status.observation.revision;
  return {...status,...(status.observation.gap?{bagRead:{kind:'injured' as const,revision,total:2,remainingMs:8000}}:{}),
    inventoryView:{state:'complete',scope:'player-5-45',revision,items:[{item:'dirt',count:2}],equipment}};
}
const hurt=frame('injured'), normal=frame('normal','10'), recovered=frame('normal','12');
const key=(status:client.Status)=>client.firstBagKey(status);
const read=(status:client.Status,raw:unknown)=>client.inventorySnapshot(raw,key(status),true,true,status.observation?.revision);
afterEach(()=>vi.unstubAllGlobals());
test('injury permits only narrow manual inventory, never current player or general reads',()=>{
  expect(key(hurt)).toBeTruthy();
  expect(client.currentPlayer(hurt)).toBeUndefined();
  expect(client.inventoryKey(hurt)).toBeUndefined();
  expect(client.inventoryItems(reply(hurt),key(hurt))).toBeUndefined();
  expect(read(hurt,reply(hurt))).toEqual({items:[{item:'dirt',count:2}],equipment,injuryLease:8000});
  expect(read(normal,reply(normal))?.items).toEqual([{item:'dirt',count:2}]);
  expect(key(reply(hurt))).toBeUndefined();
});
test('20 to 19 to 20 with the same total retires old reads, not heartbeats',()=>{
  expect(key(normal)).toBe(key(recovered));
  expect(key(normal)).not.toBe(key(hurt));
  expect(read(normal,reply(recovered))).toBeDefined();
  expect(read(normal,reply(hurt))).toBeUndefined();
  expect(read(recovered,reply(normal))).toBeUndefined();
  expect(read(recovered,reply(hurt))).toBeUndefined();
  expect(read(hurt,reply(recovered))).toBeUndefined();
});
test('reject extra marker, changed session, context or incorrect frame',()=>{
  for(const patch of [{bagRead:{}},{inventory:2},{closed:true},{paused:true},{stopping:true},{state:'closed'},{session:{state:'running',clientState:'disconnected'}},
    {body:undefined},{body:{...hurt.body,context:{...context,bodyEpoch:'next'}}},{observation:{...hurt.observation,error:'fail'}},
    {observation:{...hurt.observation,source:'unknown'}},{observation:{...hurt.observation,gap:false}}]) {
    expect(key({...hurt,...patch} as client.Status)).toBeUndefined();
  }
  expect(key({...normal,observation:hurt.observation})).toBeUndefined();
});
test('reject contradictory totals, vitals during injury, altered slot data and incomplete replies',()=>{
  const response=reply(hurt);
  for (const patch of [{bagRead:undefined},{bagRead:{...response.bagRead,total:3}},{inventory:2},
    ...[0,-1,0.5,10001,'1',null,undefined].map(remainingMs=>({bagRead:{...response.bagRead,remainingMs}})),
    ...['0','-1','1.2','00',' ','01',1].map(revision=>({bagRead:{...response.bagRead,revision}})),
    {bagRead:{...response.bagRead,stamp:'extra'}},
    ...[{revision:'unknown'},{vitals:{health:20,food:12}},{equipment:undefined},{equipment:{...equipment,head:{item:'other',count:1}}}]
      .map(fields=>({inventoryView:{...response.inventoryView,...fields}}))]) expect(read(hurt,{...response,...patch})).toBeUndefined();
  expect(read(normal,{...reply(normal),bagRead:response.bagRead})).toBeUndefined();
});
test('short lease subtracts the entire round trip using the worse clock',async()=>{
  const path='../../web/src/InventoryView.tsx';
  const {bagLeaseLeft}=await import(path);
  expect(bagLeaseLeft(900,100,200,300,700)).toBe(400);
  expect(bagLeaseLeft(900,100,200,1000,201)).toBe(0);
  expect(bagLeaseLeft(900,100,200,101,1101)).toBe(0);
  expect(bagLeaseLeft(900,100,200,99,201)).toBe(0);
});
test('healthy dedicated reads remain available without a token; unconfirmed ones do not',async()=>{
  const path='../../web/src/InventoryView.tsx';
  const {firstBagAccess}=await import(path);
  expect(firstBagAccess(normal,false)).toBe(client.inventoryKey(normal));
  expect(firstBagAccess(hurt,false)).toBeUndefined();
  expect(firstBagAccess(hurt,true)).toBe(key(hurt));
  expect(firstBagAccess(recovered,false)).toBe(client.inventoryKey(recovered));
});
test('only the uncertain manual read uses the current CSRF token and forbids redirects',async()=>{
  const storage=new Map();
  vi.stubGlobal('sessionStorage',{getItem:storage.get.bind(storage),setItem:storage.set.bind(storage),removeItem:storage.delete.bind(storage)});
  const fetch=vi.fn<typeof globalThis.fetch>(async()=>Response.json({}));vi.stubGlobal('fetch',fetch);
  const token='a'.repeat(48),signal=new AbortController().signal;
  await expect(client.api.inventory(signal,true)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({paired:true,expiresInMs:60000,csrfToken:token}));
  await client.pair('fixture');
  await client.api.inventory(signal,true);
  const init=fetch.mock.calls.at(-1)?.[1];
  expect(new Headers(init?.headers).get('x-csrf-token')).toBe(token);
  expect(init).toMatchObject({mode:'same-origin',redirect:'error',cache:'no-store'});
  await client.api.inventory(signal);
  await client.api.status(signal);
  for (const [,options] of fetch.mock.calls.slice(-2)) expect(new Headers(options?.headers).has('x-csrf-token')).toBe(false);
  const unknown = { ...hurt, inventoryView: { state: 'unknown' } };
  const header = { 'X-Bag-Read': 'expired' };
  const hint = async (body: unknown, expectedKey = key(hurt), headers = header) => {
    fetch.mockResolvedValueOnce(Response.json(body, { headers }));
    return client.api.inventory(signal, true, expectedKey);
  };
  expect(await hint(unknown)).toBe(client.expiredBag);
  expect(await hint(unknown, key(normal))).toEqual(unknown);
  expect(await hint(unknown, key(hurt), {'X-Bag-Read':'other'})).toEqual(unknown);
  expect(await hint(reply(hurt))).not.toBe(client.expiredBag);
  expect(await hint({ ...unknown, inventoryView: {state:'unknown',items:[]} })).not.toBe(client.expiredBag);
  expect(await hint({ ...unknown, bagRead: {} })).not.toBe(client.expiredBag);
  fetch.mockResolvedValueOnce(Response.json(unknown,{ headers:header }));
  expect(await client.api.inventory(signal,false,key(hurt))).toEqual(unknown);
  storage.clear();
  await expect(client.api.inventory(signal,true)).rejects.toThrow();
  await client.api.inventory(signal,false);
  expect(new Headers(fetch.mock.calls.at(-1)?.[1]?.headers).has('x-csrf-token')).toBe(false);
});

test('injury risk warns to stop without promising recovery or exposing actions or vitals',async()=>{
  const path='../../web/src/PlayerInventory.tsx';
  const {PlayerInventory}=await import(path);
  const render=(zh:boolean,readable=true,injured=true)=>renderToStaticMarkup(createElement(PlayerInventory,{
    zh,status:hurt,ready:true,inventory:{firstBag:true,uncertain:true,injured,readable},landmark:{}
  }));
  expect(render(true)).toMatch(/受伤.*停止.*查看背包/);
  expect(render(false)).toMatch(/Player injured.*Stop now.*View inventory/);
  expect(render(false)).not.toMatch(/health of 20|class="vitals"|Local landmark|wait for health/i);
  expect(render(false,false)).not.toContain('View inventory');
  expect(render(false,false)).toContain('Stop for safety');
  expect(render(false,true,false)).not.toMatch(/injur|damage/i);
  expect(render(true,true,false)).toMatch(/状态未确认.*停止.*尝试.*查看背包/);
});
