import {it,expect} from 'vitest';
import {planMenu,normalize,intact,summary} from './tool-menu.mjs';
const stack=(itemId,itemCount)=>({itemId,itemCount,components:[],removeComponents:[]});
const w=(table,rows)=>{const slots=Array(46).fill(null);for(const [k,type,count] of rows)slots[k]={type,count,slot:k};return {slots,inventoryStart:table?10:9,inventoryEnd:table?46:45,type:table?'minecraft:crafting':'minecraft:inventory',id:+table};};
it('builds exact one-result transactions; never consumes the surplus or another tool',()=>{
  expect(planMenu(w(false,[[9,333,1],[36,134,2]]),'boards').steps.map(s=>s.slot)).toEqual([36,1,36,0,10]);
  const pick=planMenu(w(true,[[37,36,6],[38,947,4]]),'wood');
  expect(pick.steps.map(s=>s.slot)).toEqual([37,1,2,3,37,38,5,8,38,0,39]);
  expect(pick.steps.filter(s=>s.slot===0)[0].cursor).toEqual([914,1]);
  const stone=planMenu(w(true,[[37,35,3],[38,947,2],[39,914,1]]),'stone');
  expect(stone.steps.map(s=>s.slot)).toEqual([37,1,2,3,38,5,8,0,37]);
  for(const bad of [w(false,[[36,36,8],[37,947,4]]),w(true,[[38,36,3],[37,947,1]]),w(true,[[38,36,4],[37,947,2],[0,914,1]])])expect(()=>planMenu(bad,'wood')).toThrow();
});
it('checks scope, cursor, optional hashed slot and rejects component-bearing transfers',()=>{
  const step={slot:36,button:0,cursor:[36,6],after:null};const p={slot:36,windowId:0,mode:0,mouseButton:0,stateId:7,changedSlots:[{location:36,item:stack(undefined,0)}],cursorItem:stack(36,6)};
  expect(normalize(p,step,0).changedSlots[0].item).toBeNull();
  for(const patch of [{stateId:-1},{mode:1},{slot:37},{windowId:4},{cursorItem:stack(36,5)},{cursorItem:{...stack(36,6),components:[{}]}}])expect(()=>normalize({...p,...patch},step,0)).toThrow();
  const menu=w(true,[[37,36,6],[38,947,4]]);expect(intact(menu)).toBe(true);
  expect(summary(menu).map(s=>s.slot)).toEqual([0,1]);
});
