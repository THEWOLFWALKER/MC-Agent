import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { inventoryKey, inventoryItems, inventorySnapshot, inventoryProfile } from '../../web/src/api.js';
const path = '../../web/src/InventoryView.tsx';
const { InventoryView } = await import(path);
const context = { serverProfileId:inventoryProfile, accountId:'fixture', worldGenerationId:'world', dimension:'overworld', connectionEpoch:'a', bodyEpoch:'b' };
const observation = {source:'observed-server',freshness:'current',gap:false,revision:'r1',mode:'3d',threeDimensional:true};
const empty = {head:null,chest:null,legs:null,feet:null,offhand:null};
const dirt = (count:number) => ({item:'dirt',count});
const equipment = {...empty,head:dirt(1),offhand:dirt(2)};
function result(extra:object, count=3) {
  return {state:'running',paused:false,stopping:false,session:{state:'running'},context,inventory:count,observation,
    inventoryView:{state:'complete',revision:'r1',scope:'player-5-45',items:count?[dirt(count)]:[],...extra}};
}
const read = (extra:object,count=3) => { const value=result(extra,count); return inventorySnapshot(value,inventoryKey(value),true); };
test('only a dedicated complete snapshot may include the five slots',()=>{
  const full=result({equipment});
  expect(inventoryItems(full,inventoryKey(full))).toBeUndefined();
  expect(inventorySnapshot(full,inventoryKey(full),false)).toBeUndefined();
  expect(read({equipment})).toEqual({items:[dirt(3)],equipment});
  expect(read({})).toEqual({items:[dirt(3)]});
  expect(read({equipment:empty},0)).toEqual({items:[],equipment:empty});
});
test('reject incomplete, extra, contradictory and wrong-frame slot data, not just bad totals',()=>{
  const {feet,...missing}=empty;
  for(const bad of [undefined,null,[],missing,{...empty,extra:null},{...empty,offhand:undefined},
    {...equipment,feet:dirt(1)},{...empty,head:{item:'other',count:1}},{...empty,legs:{...dirt(1),tag:'opaque'}},
    ...[0,1.2,-1,65,'1'].map(count=>({...empty,feet:{item:'dirt',count}}))]) {
    expect(read({equipment:bad})).toBeUndefined();
  }
  expect(read({equipment,revision:'r2'})).toBeUndefined();
  expect(read({equipment,extra:true})).toBeUndefined();
  expect(read({equipment,items:[dirt(4)]})).toBeUndefined();
  expect(read({equipment:{...empty,offhand:dirt(65)}},65)).toBeUndefined();
});
test('subtract all occupied slots before rounding each remaining kind to 64-stack capacity',()=>{
  expect(read({equipment},36*64+3)).toBeDefined();
  expect(read({equipment},36*64+4)).toBeUndefined();
  expect(read({equipment:empty,items:[dirt(35*64+1),{item:'stick',count:1}]},35*64+2)).toBeUndefined();
});
test('only a complete view renders equipment, without double-counting or manufacturing empty slots',()=>{
  const render = (state:string,zh:boolean,summary:object|undefined) => renderToStaticMarkup(createElement(InventoryView,{zh,inventory:{view:{state,queried:1,...summary}}}));
  const markup=render('complete',false,read({equipment}));
  expect(markup).toContain('Equipment and offhand slots');
  expect(markup).toContain('Offhand slot');
  expect(markup.match(/data-slot=/g)).toHaveLength(5);
  expect(markup.match(/<li>/g)).toHaveLength(1);
  expect(markup.match(/Empty/g)).toHaveLength(3);
  expect(render('complete',true,read({equipment}))).toContain('副手槽');
  expect(render('complete',false,read({}))).not.toContain('data-slot=');
  for(const state of ['unknown','lost','denied','expired','loading']) expect(render(state,false,read({equipment}))).not.toContain('data-slot=');
});
