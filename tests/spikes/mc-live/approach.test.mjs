import {it,expect} from 'vitest';
import {selectApproach, corridorPose, allowedMotion} from './face.mjs';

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
