import {it,expect} from 'vitest';
import {selectTree,ray,recipe,clickGuard,inventory,order} from './wood.mjs';
const cell=(x,y,z)=>x===3 && z===0 && y>=10 && y<=12?'oak_log':y===9?'grass_block':'air';
const here=[.5,10,.5];
it('takes the shortest safe cardinal route and never tunnels or assumes missing world',()=>{
  expect(selectTree(here,cell)).toEqual({wood:'oak',target:[3,10,0],path:[[0,10,0],[1,10,0],[2,10,0]]});
  for(const hazard of [undefined,'lava','short_grass','oak_leaves']) expect(selectTree(here,(x,y,z)=>x===1&&y===10?hazard:cell(x,y,z))).toBeUndefined();
  expect(selectTree(here,(x,y,z)=>x===3&&y===11?'air':cell(x,y,z))).toBeUndefined();
  expect(selectTree(here,(x,y,z)=>cell(x-15,y,z))).toBeUndefined();
});
it('rejects a center ray hitting the upper log, and facing away',()=>{
  const aim=(pitch,yaw=-90)=>ray([2.5,10,.5],[yaw,pitch],[3,10,0]);
  expect(aim(65)).toBe(true);expect(aim(48)).toBe(false);expect(aim(65,90)).toBe(false);expect(aim(65,-70)).toBe(true);expect(aim(65,-40)).toBe(false);
});
it('does not treat an output icon or wrong signed slot as an acquired stack',()=>{
  const a=[{slot:9,item:'oak_planks',count:4}];
  expect(inventory('postPlanks','oak',a)).toBe(true);
  for(const v of [[],[...a,...a],[{...a[0],count:3}],[{...a[0],slot:0}],[{...a[0],item:'birch_planks'}]])expect(inventory('postPlanks','oak',v)).toBe(false);
});
it('selects only the exact 2x2 table recipe with all four matching planks',()=>{
  const table={requiresTable:false,result:{id:333,count:1},ingredients:null,inShape:[[36,36],[36,36]].map(row=>row.map(id=>({id,count:1}))),outShape:null,delta:[{id:36,count:-4},{id:333,count:1}]};
  expect(recipe([table],'oak','postTable')).toBe(table);
  for(const v of [[],[table,table],[{...table,requiresTable:true}],[{...table,inShape:null}],[{...table,delta:[{id:36,count:-3}]}]])expect(()=>recipe(v,'oak','postTable')).toThrow();
});
it('requires the exact click sequence and forbids premature or repeated output',()=>{
  const click=(slot,mouseButton=0,mode=0)=>({windowId:0,stateId:4,slot,mouseButton,mode,changedSlots:[{location:slot,item:{itemCount:0,components:[],removeComponents:[]}}],cursorItem:{itemCount:0,components:[],removeComponents:[]}});
  for(const bad of [click(0),click(-999),click(36,0,1),{...click(36),windowId:1}])expect(()=>clickGuard('oak','postPlanks')(bad)).toThrow();
  const guard=clickGuard('oak','postPlanks');expect(()=>guard(click(36))).toThrow();expect(()=>guard(click(36))).toThrow();
  expect(order('postPlanks')).toEqual([[36,0],[4,1],[0,0],[9,0]]);expect(order('postTable')).toHaveLength(7);
});
