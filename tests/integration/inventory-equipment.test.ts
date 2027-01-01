import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
// Load the offline candidate substitutions before the server imports its adapter.
import { open, status, view, windowItems } from './helpers/candidate-inventory.js';
import { createControlServer } from '../../src/server/index.js';
import { projectInventoryView } from '../../src/control/inventory-view.js';
import * as candidate from '../../src/adapters/minecraft/candidate.js';

const empty = { head:null, chest:null, legs:null, feet:null, offhand:null };
const local = { host:'127.0.0.1:4040', origin:'http://127.0.0.1:4040' };
const code = 'a'.repeat(40);
async function fixture(mode: 'managed'|'unmanaged'|'landmark' = 'managed') {
  const f = await open();
  const webRoot = join(f.root,'web'); mkdirSync(webRoot);
  writeFileSync(join(webRoot,'index.html'),'<html><div id="root"></div></html>');
  const app = createControlServer(f.runtime, { webRoot, pairing:true, pairingCode:code, playerInventory:true,
    ...(mode !== 'unmanaged' && {setupManaged:true as const}), ...(mode === 'landmark' && {playerLandmarkPort:12345}) });
  const paired = await app.inject({method:'POST',url:'/api/v1/pair',headers:local,payload:{code}});
  const token = paired.cookies[0]!;
  const query = (url = view) => app.inject({url,headers:{...local,cookie:`${token.name}=${token.value}`}});
  return {...f,app,query};
}

it.each(['managed','landmark'] as const)('projects exact slot assignments only on a paired %s manual read', async mode => {
  const f = await fixture(mode);
  try {
    expect((await f.app.inject({url:view,headers:local})).statusCode).toBe(401);
    expect((await f.query(`${view}&equipment=true`)).statusCode).toBe(400);
    expect(f.peek).not.toHaveBeenCalled();
    const sample = vi.spyOn(candidate,'minecraftInventory');
    const frame = windowItems(5,2);
    for (const slot of [5,6,7,8]) frame.items[slot] = {itemId:8,itemCount:slot-4,addedComponentCount:0,
      removedComponentCount:0,components:[],removeComponents:[]};
    f.packet('window_items',frame);
    const result = await f.query(); const body = result.json();
    expect(result.headers['cache-control']).toContain('no-store');
    expect(body.inventoryView).toStrictEqual({state:'complete',revision:body.observation.revision,scope:'player-5-45',
      items:[{item:'oak_planks',count:7},{item:'stick',count:10}],equipment:{
        head:{item:'stick',count:1}, chest:{item:'stick',count:2}, legs:{item:'stick',count:3},
        feet:{item:'stick',count:4}, offhand:{item:'oak_planks',count:4} }});
    expect(body.inventory).toBe(17);expect(f.peek).toHaveBeenCalledTimes(1);
    expect(sample).toHaveBeenCalledTimes(1);expect(sample.mock.calls[0]![0]).toBe(f.peek.mock.results[0]!.value);
    for(const spy of [f.getter,f.observe,f.snapshot,f.predicted,f.write])expect(spy).not.toHaveBeenCalled();
    expect((await f.query(status)).json()).not.toHaveProperty('inventoryView');
    expect((await f.get()).json().inventoryView).not.toHaveProperty('equipment');
    expect(f.runtime.control.status('inventory').inventoryView).not.toHaveProperty('equipment');
    expect(sample).toHaveBeenCalledTimes(3);
    f.packet('window_items',windowItems(0,3));
    expect((await f.query()).json().inventoryView).toMatchObject({items:[],equipment:empty});
    f.packet('respawn',{});expect((await f.query()).json().inventoryView).toStrictEqual({state:'unknown'});
  } finally {await f.app.close();}
});

it('keeps a dedicated but unmanaged inventory aggregate unchanged',async()=>{
  const f = await fixture('unmanaged');
  try {
    const body = (await f.query()).json();
    expect(body.inventoryView).toStrictEqual({state:'complete',revision:body.observation.revision,scope:'player-5-45',items:[{item:'oak_planks',count:7}]});
  } finally {await f.app.close();}
});

it('does not release a different runtime’s slots through the original paired service',async()=>{
  const f = await fixture();const other = await open(8);
  try {
    f.runtime.control.attach(other.runtime);
    expect((await f.query()).json().inventoryView).toStrictEqual({state:'unknown'});
  } finally {f.runtime.control.attach(f.runtime);await f.app.close();}
});

it('withdraws earlier offhand evidence after a gap, invalid frame or pause', async()=>{
  const f = await fixture();
  try {
    expect((await f.query()).json().inventoryView.equipment).toStrictEqual({...empty,offhand:{item:'oak_planks',count:4}});
    const sample = vi.spyOn(candidate,'minecraftInventory');
    sample.mockReturnValueOnce(undefined);
    expect((await f.query()).json().inventoryView).toStrictEqual({state:'unknown'});
    const stack = Object.freeze({slot:45,item:'stick',count:3});
    sample.mockReturnValueOnce(Object.freeze([stack,Object.freeze({...stack,count:4})]));
    expect((await f.query()).json().inventoryView).toStrictEqual({state:'unknown'});
    await f.runtime.control.command({requestId:'pause-equipment',command:'pause',payload:{}});
    f.packet('window_items',windowItems(8,2));
    expect((await f.query()).json().inventoryView).toStrictEqual({state:'unknown'});
    expect(sample).toHaveBeenCalledTimes(2);
  } finally {await f.app.close();}
});

it('requires actual frozen data fields rather than inherited or accessor-backed slot evidence',()=>{
  const read = vi.fn(()=>1);
  const inherited = Object.freeze(Object.create({item:'dirt',slot:5,count:1}));
  const dynamic = Object.freeze({item:'dirt',slot:5,get count(){return read();}});
  for (const stack of [dynamic,inherited]) {
    expect(projectInventoryView('1',1,Object.freeze([stack]),true)).toStrictEqual({state:'unknown'});
  }
  expect(read).not.toHaveBeenCalled();
});

it('never turns an incomplete, duplicate, mutable, corrupt or unbalanced list into empty equipment',()=>{
  const stack = Object.freeze({slot:5,item:'dirt',count:1});
  for(const slot of [4,5,46,5.5,NaN])expect(projectInventoryView('1',2,Object.freeze([stack,Object.freeze({...stack,slot})]),true)).toStrictEqual({state:'unknown'});
  for(const slots of [undefined,[],[stack],Object.freeze([{...stack}]),Object.freeze(Array(1)),Object.freeze([Object.freeze({...stack,count:65})]),Object.freeze([Object.freeze({...stack,item:'INVALID'})])]){
    expect(projectInventoryView('1',1,slots,true)).toStrictEqual({state:'unknown'});
  }
  expect(projectInventoryView('1',2,Object.freeze([stack]),true)).toStrictEqual({state:'unknown'});
  expect(projectInventoryView('1',undefined,Object.freeze([]),true)).toStrictEqual({state:'unknown'});
});

it('copies only item and stack count without consulting NBT or inferring gear from item names',()=>{
  const nbt = vi.fn(()=>{throw Error('not public');});
  const head = Object.freeze({slot:5,item:'dirt',count:1,get nbt(){return nbt();},components:['private']});
  const slots = Object.freeze([head,Object.freeze({slot:9,item:'iron_boots',count:1})]);
  expect(projectInventoryView('1',2,slots,true)).toStrictEqual({state:'complete',scope:'player-5-45',revision:'1',
    items:[{item:'dirt',count:1},{item:'iron_boots',count:1}],equipment:{...empty,head:{item:'dirt',count:1}}});
  expect(nbt).not.toHaveBeenCalled();
});
