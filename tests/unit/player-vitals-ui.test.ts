import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { inventoryKey, inventorySnapshot, inventoryProfile } from '../../web/src/api.js';
const path = '../../web/src/InventoryView.tsx';
const { InventoryView } = await import(path);
const context = {serverProfileId:inventoryProfile,accountId:'fixture',worldGenerationId:'world',dimension:'overworld',connectionEpoch:'c',bodyEpoch:'b'};
const observation = {source:'observed-server',freshness:'current',gap:false,revision:'r1',mode:'3d',threeDimensional:true};
const equipment = {head:null,chest:null,legs:null,feet:null,offhand:null};
const vitals = {health:20,food:12};
const read = (extra:object,dedicated=true,managed=true) => {
  const result = {state:'running',paused:false,stopping:false,session:{state:'running'},context,inventory:0,observation,
    inventoryView:{state:'complete',revision:'r1',scope:'player-5-45',items:[],...extra}};
  return inventorySnapshot(result,inventoryKey(result),dedicated,managed);
};
const render = (snapshot:unknown,zh=false,state='complete',managed=true) => renderToStaticMarkup(createElement(InventoryView,
  {zh,inventory:{view:{state,queried:1,...snapshot as object},managed}}));

test('only a managed dedicated complete inventory with equipment accepts recent vitals',()=>{
  for (const food of [12,16,20]) expect(read({equipment,vitals:{health:20,food}})?.vitals).toEqual({health:20,food});
  expect(read({vitals})).toBeUndefined();
  expect(read({equipment,vitals},false)).toBeUndefined();
  expect(read({equipment,vitals},true,false)).toBeUndefined();
  expect(read({equipment,vitals,revision:'other'})).toBeUndefined();
  expect(read({equipment,vitals,state:'unknown'})).toBeUndefined();
});
test('label only nonempty effect mirror counts from the same managed equipment snapshot',()=>{
  for (const effectCount of [1,2,64]) {
    const snapshot = read({equipment,effectCount});
    expect(snapshot).toMatchObject({effectCount});
    expect(render(snapshot,true)).toContain(`本地记录了 ${effectCount} 条状态效果，可能不完整。`);
    expect(render(read({equipment,effectCount,vitals}))).toContain(`Locally recorded effects: ${effectCount} (may be incomplete).`);
    for(const state of ['expired','loading','lost','denied','unknown']) expect(render(snapshot,false,state)).not.toContain('Locally recorded effects');
  }
  expect(render(read({equipment,vitals}))).not.toContain('Locally recorded effects');
  for (const effectCount of [0,-1,65,1.2,'2',null,undefined,false,{}]) expect(read({equipment,effectCount})).toBeUndefined();
  expect(read({effectCount:1})).toBeUndefined();
  expect(read({equipment,effectCount:1},true,false)).toBeUndefined();
  expect(read({equipment,effectCount:1,revision:'old'})).toBeUndefined();
});
test('discard malformed, partial, extra and out-of-gate samples',()=>{
  for(const bad of [null,undefined,[],{food:12},{health:20},{...vitals,age:0},
    ...[19,21,19.9,'20',false,null,NaN].map(health=>({...vitals,health})),
    ...[11,21,14.1,'12',false,null,Infinity].map(food=>({...vitals,food}))]) {
    expect(read({equipment,vitals:bad})).toBeUndefined();
  }
});
test('render last reported numbers, unknown on omitted sample and no panel on a legacy inventory',()=>{
  const snapshot=read({equipment,vitals});
  const english=render(snapshot);
  expect(english).toContain('Last received health and hunger (not live)');
  expect(english).toMatch(/Health.*>20<.*Hunger.*>12</);
  expect(render(snapshot,true)).toContain('最近收到的生命/饥饿值（非实时）');
  expect(render(snapshot,true)).not.toMatch(/满血|%/);
  expect(render(read({equipment}))).toContain('Unknown');
  expect(render(read({equipment}),true)).toContain('未知');
  expect(render(read({}))).not.toContain('class="vitals"');
  expect(render(snapshot,false,'complete',false)).not.toContain('class="vitals"');
  for (const state of ['expired','loading','lost','denied','unknown']) expect(render(snapshot,false,state)).not.toContain('class="vitals"');
});
