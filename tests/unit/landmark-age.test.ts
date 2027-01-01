import { test, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { inventoryProfile } from '../../web/src/api.js';
const path='../../web/src/PlayerLandmark.tsx';
const {distanceWindow,PlayerLandmark}=await import(path);
const context={serverProfileId:inventoryProfile,accountId:'fixture',worldGenerationId:'world',dimension:'minecraft:overworld',connectionEpoch:'c',bodyEpoch:'b'};
function frame(x=-1.25,y=8,z=-5.75,revision='45') {
  const observation={mode:'3d',source:'observed-server',freshness:'current',gap:false,threeDimensional:true,revision};
  return {context,inventory:2,session:{state:'running'},state:'running',paused:false,stopping:false,observation,
    body:{...observation,dimension:context.dimension,legacy2d:false,supported:true,context,x,y,z,pose:{x,y,z}}};
}
const original=frame();
test('same-cell revisions keep the initial deadline; observed crossing permanently retires the sample',()=>{
  const remaining=distanceWindow(original,100,10);
  expect(remaining(frame(-1.8,8.9,-5.1,'46'),500,510)).toBe(9500);
  expect(remaining(frame(-.98,8,-5.75,'47'),600,610)).toBe(0);
  expect(remaining(original,700,710)).toBe(0);
  for(const changed of [frame(-1.25,7.99),frame(-1.25,8,-6.01)]) expect(distanceWindow(original,0,0)(changed,1,1)).toBe(0);
});
test('both clocks include the whole request; expiry and rollback cannot revive',()=>{
  for(const [wall,mono] of [[10010,20],[10,10020],[9,21],[11,19]]) {
    const remaining=distanceWindow(original,10,20);
    expect(remaining(original,wall,mono)).toBe(0);
    expect(remaining(original,11,21)).toBe(0);
  }
  expect(distanceWindow(original,0,0)(original,9999,500)).toBe(1);
});
test('missing, inconsistent or non-finite position and mismatched identity cannot attest a cell',()=>{
  const body=original.body;
  for(const invalid of [{...original,body:undefined},{...original,paused:true},frame(NaN),frame(Infinity),
    ...[{pose:undefined},{x:'1',pose:{...body.pose,x:'1'}},{pose:{...body.pose,x:-1.3}},{revision:'44'},{context:{...context,bodyEpoch:'next'}}].map(fields=>({...original,body:{...body,...fields}}))]) {
    expect(distanceWindow(invalid,0,0)).toBeUndefined();
    expect(distanceWindow(original,0,0)(invalid,1,1)).toBe(0);
  }
});
test('a known landmark stays non-saveable after distance removal; saved wording remains unchanged',()=>{
  const render=(entry:object,zh=false)=>renderToStaticMarkup(createElement(PlayerLandmark,{entry,zh}));
  const distance={result:{state:'distance',blocks:7}};
  expect(render(distance)).toContain('At query time, estimated 3D distance: 7 blocks.');
  expect(render(distance,true)).toMatch(/查询时.*7 格/);
  expect(render({known:true})).not.toContain('Save current foot cell');
  expect(render({spent:true})).not.toContain('Save current foot cell');
  expect(render({spent:true,result:{state:'saved'}})).toContain('Saved.');
  expect(render({})).toContain('Save current foot cell');
});
