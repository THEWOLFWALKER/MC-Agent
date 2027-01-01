import {it,expect} from 'vitest';
import {selectApproach, corridorPose, allowedMotion, emptyBush} from './face.mjs';

const start={x:17.55,y:64,z:-6.5};
const shape={origin:[17,64,-7],stand:[18,64,-7],target:[18,64,-6],block:'red_sand'};
const terrain=(override={})=>(x,y,z)=>{
  const key=[x,y,z].join(',');
  if(Object.hasOwn(override,key))return override[key];
  if(y===63)return 'terracotta';
  if(key==='18,64,-6')return 'red_sand';
  if(y===64 && (x!==18 || z!==-7) && (x!==17 || z!==-7))return 'stone';
  return 'air';
};
it('requires a safe one-edge walk and a separate adjacent reach, not an adjacent initial candidate',()=>{
  expect(selectApproach(start,terrain(),'red_sand')).toEqual(shape);
  expect(selectApproach(start,terrain({'18,64,-6':'air','17,64,-6':'red_sand'}),'red_sand')).toBeUndefined();
  expect(selectApproach(start,terrain(),'dirt')).toBeUndefined();
});
it('only ignores a verified empty bush directly behind an approach, never in front or beside it',()=>{
  const bush={name:'dead_bush',type:132,stateId:2250,boundingBox:'empty',shapes:[]};
  expect(emptyBush(bush)).toBe(true);
  const behind=terrain({'16,64,-7':'dead_bush'});
  expect(selectApproach(start,behind,'red_sand')).toBeUndefined();
  expect(selectApproach(start,behind,'red_sand',(x,y,z)=>x===16&&y===64&&z===-7&&emptyBush(bush))).toEqual(shape);
  for(const edit of [{shapes:[[0,0,0,1,1,1]]},{type:9},{name:'short_grass'},{stateId:undefined},{boundingBox:'block'},{shapes:undefined}]){
    expect(selectApproach(start,behind,'red_sand',()=>emptyBush({...bush,...edit}))).toBeUndefined();
  }
  for(const key of ['17,64,-7','16,65,-7','17,64,-8','18,64,-7','18,65,-7','19,64,-6','18,64,-6']){
    expect(selectApproach(start,terrain({[key]:'dead_bush'}),'red_sand',()=>true)).toBeUndefined();
  }
  for(const name of ['short_grass','lava','water',undefined])expect(selectApproach(start,terrain({'16,64,-7':name}),'red_sand',()=>true)).toBeUndefined();
});
it.each([['18,63,-7','air'],['17,63,-7','lava'],['18,65,-7','water'],['18,65,-6','gravel'],['18,64,-8',undefined],['18,63,-6','air']])('refuses unsafe clearance / support at %s',(key,value)=>{
  expect(selectApproach(start,terrain({[key]:value}),'red_sand')).toBeUndefined();
});
it('rejects drift, wrong y and overshoot even before dig',()=>{
  expect(corridorPose(start,shape)).toBe(true);
  expect(corridorPose({...start,x:18.3},shape)).toBe(true);
  for(const d of [{x:18.9},{z:-6.15},{y:65},{x:16.98}])expect(corridorPose({...start,...d},shape)).toBe(false);
});
it('accepts exactly a turn along the signed edge or a walk ending at the stand',()=>{
  const walk={kind:'walk',direction:{x:1,y:0,z:0},toward:{x:18,y:64,z:-7}};
  expect(allowedMotion(walk,shape)).toBe(true);
  expect(allowedMotion({kind:'turn',targetYaw:0},shape)).toBe(true);
  for(const edit of [{kind:'jump'},{kind:'turn',targetYaw:90},{direction:{x:1,y:0,z:1}},{toward:{x:19,y:64,z:-7}}])expect(allowedMotion({...walk,...edit},shape)).toBe(false);
});
