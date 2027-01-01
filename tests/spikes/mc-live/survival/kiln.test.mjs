import {it,expect} from 'vitest';
import {planMenu,summary} from './tool-menu.mjs';
import {transfer,exposed} from './kiln.mjs';
import {nextCut} from './prospect.mjs';
const menu=(slots,type='minecraft:furnace')=>{const inventoryStart=type==='minecraft:furnace'?3:10;const w={type,id:1,inventoryStart,inventoryEnd:inventoryStart+36,slots:Array(inventoryStart+36).fill(null)};for(const [slot,id,count] of slots)w.slots[slot]={type:id,count,slot};return w;};
it('plans a hollow cobble ring, then moves only an intended fuel portion and takes production',()=>{
  expect(planMenu(menu([[13,35,12]],'minecraft:crafting'),'furnace').steps.map(s=>s.slot)).toEqual([13,1,2,3,4,6,7,8,9,13,0,37]);
  expect(planMenu(menu([[13,905,3],[15,947,2]],'minecraft:crafting'),'iron').result).toEqual([934,1]);
  const w=menu([[3,36,3],[31,134,1]]);
  expect(transfer(w,36,1,1).map(s=>s.slot)).toEqual([3,1,3]);expect(transfer(w,134,0,1).map(s=>s.slot)).toEqual([31,0]);
  for(const args of [[36,0,1],[134,1,1],[36,1,4],[904,0,1],[898,2,1]])expect(()=>transfer(w,...args)).toThrow();
  const hot=menu([[2,905,3],[30,934,1]]);expect(transfer(hot,905,2,3).map(s=>s.slot)).toEqual([2,3]);
  expect(summary(hot)[0].damage).toBe(0);
});
it('never selects concealed ore, a support, or an adjacent unbounded vertical drop',()=>{
  const foot=[0,94,0],get=p=>({'1,94,0':'iron_ore','0,93,0':'iron_ore','2,94,0':'iron_ore','0,95,1':'coal_ore'}[p]??'stone');
  expect(exposed(foot,get,true)).toEqual([[1,94,0],[0,95,1]]);
  expect(exposed(foot,get,false)).toEqual([[1,94,0]]);
  expect(exposed(foot,p=>p[1]===93?'air':get(p),false)).toEqual([]);
});
it('keeps the stair heading unchanged for concealed ore and vetoes fluids, unstable roof or missing support',()=>{
  const foot=[0,94,0],stone=()=> 'stone',cut=nextCut(foot,stone);
  expect(cut.digs).toEqual([[0,96,-1],[0,95,-1],[0,94,-1],[0,93,-1]]);
  expect(nextCut(foot,p=>p[1]===93?'iron_ore':'stone')).toEqual(cut);
  for(const [point,name] of [['1,93,-1','water'],['0,97,-1','gravel'],['0,92,-1','air'],['0,91,-1',null],['0,93,-2','lava']]){
    expect(nextCut(foot,p=>String(p)===point?name:'stone')).toBeUndefined();
  }
});
