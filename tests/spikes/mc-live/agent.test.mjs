import { it, expect } from 'vitest';
import { registerObservationProducer } from '../../../src/motor/observation-authority.ts';
import { SystemClock } from '../../../src/contracts/index.ts';
import { reserveJoin, selectFace, joinReadiness } from './face.mjs';
import { capture } from './wire.mjs';

it('production refuses arbitrary real-source registration at runtime', () => {
  expect(() => registerObservationProducer({},new SystemClock(),'observed-server')).toThrow(/source/);
});

it('permission revoked within the join reservation cannot continue to connection',()=>{
  const ctl=new AbortController();
  expect(()=>reserveJoin(ctl.signal,()=>{ctl.abort(Error('revoked'));return true;})).toThrow('revoked');
  expect(()=>reserveJoin(new AbortController().signal,()=>false)).toThrow('already-joined');
});

it('requires decoded normal even when the plugin has no difficulty field; wrong phase and silence do not count',()=>{
  const gate=joinReadiness();
  const conditions={identified:true,spawned:true,positioned:true,grounded:true,inventory:true,clock:true};
  expect(gate.report(conditions).ready).toBe(false);
  gate.receive('play','bundle_delimiter',undefined);
  gate.receive('configuration','difficulty',{difficulty:'normal'});
  expect(gate.report(conditions).ready).toBe(false);
  gate.receive('play','difficulty',{difficulty:'normal'});
  expect(gate.report(conditions)).toMatchObject({ready:true,difficulty:'normal',difficultyType:'string'});
  for(const name of Object.keys(conditions))expect(gate.report({...conditions,[name]:false})).toMatchObject({ready:false,[name]:false});
  expect(gate.report(conditions,'hard').ready).toBe(false);
  gate.receive('play','difficulty',{difficulty:'hard'});
  expect(gate.invalid).toBe(true);
  const missing=joinReadiness();
  missing.receive('play','difficulty',undefined);
  expect(missing.invalid).toBe(true);
});
it.each([2,undefined,null,'easy','hard','peaceful','NORMAL',''])('rejects and latches incompatible difficulty %s',difficulty=>{
  const gate=joinReadiness();
  gate.receive('play','difficulty',{difficulty});gate.receive('play','difficulty',{difficulty:'normal'});
  expect(gate.invalid).toBe(true);
});

// Pure geometry cases only. No simulated body or game-success test.
function room(x, y, z, material='red_sand') {
  const cells = new Map();
  for(let i=-2;i<=2;i++) for(let j=-2;j<=2;j++) for(let k=-1;k<=2;k++) {
    cells.set(`${x+i},${y+k},${z+j}`,k===-1?'orange_terracotta':'air');
  }
  cells.set(`${x+1},${y},${z}`,material);
  return {cells, pick:()=>selectFace({ x:x+.56,y,z:z+.5 }, (...coords)=>cells.get(coords.join(',')))};
}
it.each([[9,77,-3,'red_sand'],[-248,51,539,'dirt']])('selects from translated stand %i,%i,%i without coordinates', (x,y,z,block)=>{
  expect(room(x,y,z,block).pick()).toEqual({target:[x+1,y,z],block});
});
it.each([[0,70,0,'air'],[1,70,0,'air'],[1,72,0,'red_sand'],[0,72,0,'water'],[1,71,1,'lava'],[1,71,0,'cactus'],[2,71,0,undefined]])('refuses unsupported, hazardous or missing neighbour %i,%i,%i %s', (x,y,z,block)=>{
  const {cells,pick}=room(0,71,0); cells.set(`${x},${y},${z}`,block);expect(pick()).toBeUndefined();
});
it('never targets own support or distant material',()=>{
  const {cells,pick}=room(0,71,0,'air');cells.set('0,70,0','dirt');cells.set('2,71,0','red_sand');expect(pick()).toBeUndefined();
});
it.each(['missing-air','wrong-item','foreign-collector','wrong-target','no-collect','no-inventory','wrong-slot','growth','preexisting','lost-slot'])('rejects insufficient protocol evidence: %s', defect=>{
  const target={x:9,y:52,z:5};
  const w=capture(target,{block:'red_sand',before:2});
  w.receive('login',{entityId:15,isHardcore:false,worldState:{name:'minecraft:overworld',gamemode:'survival'}});
  w.receive('window_items',{windowId:0,carriedItem:{itemCount:0},items:Array.from({length:46},(_,i)=>i===36?{itemId:62,itemCount:2}:{itemCount:0})});
  w.begin(15);
  if(defect!=='missing-air')w.receive('block_change',{location:target,type:0});
  w.receive('spawn_entity',{entityId:33,type:71,...target,x:defect==='wrong-target'?10:9});
  w.receive('entity_metadata',{entityId:33,metadata:[{key:8,type:'item_stack',value:{itemId:defect==='wrong-item'?28:62,itemCount:1}}]});
  if(defect!=='no-collect')w.receive('collect',{collectorEntityId:defect==='foreign-collector'?16:15,collectedEntityId:33,pickupItemCount:1});
  if(defect!=='no-inventory')w.receive('set_slot',{windowId:0,slot:defect==='wrong-slot'?37:36,item:{itemId:62,itemCount:defect==='growth'?4:defect==='preexisting'?2:3}});
  if(defect==='lost-slot')w.receive('set_slot',{windowId:0,slot:36,item:{itemCount:0}});
  expect(w.summary().complete).toBe(false);
});
