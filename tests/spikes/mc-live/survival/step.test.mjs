import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {planRise,edgeSafe,progress,drive} from './step.mjs';
import {EventEmitter} from 'node:events';
import {flightWindow} from './landing.mjs';
const terrain=JSON.parse(gunzipSync(readFileSync(new URL('./wood-terrain.json.gz',import.meta.url))));
const read=(x,y,z)=>terrain.columns[[x,z]]?.[y-terrain.y0];
it('recomputes a six-edge path from observed cells; one rise budget, no supplied waypoints',()=>{
  const p=planRise(terrain.player.Pos,read);
  expect(p.path).toHaveLength(7);expect(p.target).toEqual([-3,97,12]);expect(p.wood).toBe('oak');
  expect(p.path.filter((a,i)=>i&&a[1]>p.path[i-1][1])).toHaveLength(1);
  expect(planRise([10.5,14,-1.5],(x,y,z)=>read(x-11,y+82,z+9)).target).toEqual([8,15,3]);
});
const route={origin:[0,4,0],stand:[1,5,0]};
const land=(x,y,z)=>z===0&&x>=0&&x<=1?(y===x+3?'grass_block':'air'):undefined;
it('forbids a second jump, unknown swept volume, liquid and head strikes',()=>{
  expect(edgeSafe(route,land)).toBe(true);
  for(const [at,hazard] of [[[0,7,0],'oak_leaves'],[[0,6,0],undefined],[[1,7,0],'oak_log'],[[1,4,0],'water'],[[1,4,0],'air']]){
    expect(edgeSafe(route,(...v)=>String(v)===String(at)?hazard:land(...v))).toBe(false);
  }
  const stairs=(x,y,z)=>z===0&&x>=0&&x<=3?(x===3&&y>=6?'oak_log':y===Math.min(2,x)+3?'dirt':'air'):undefined;
  expect(planRise([.5,4,.5],stairs)).toBeUndefined();
});
it('stops on damage, early lateral movement, bad height, drift, speed and collision',()=>{
  const jump={pos:[.5,4.42,.5],vel:[0,.33,0],health:20,ground:false,collision:false};
  expect(progress(route,[jump])).toBe('advance');
  for(const bad of [{health:19},{pos:[.71,4.42,.5]},{pos:[.5,5.5,.5]},{pos:[.5,4.42,.72]},{vel:[.4,0,0]},{collision:true},{ground:true}]){
  expect(()=>progress(route,[{...jump,...bad}])).toThrow();
  }
});
it('does not continue forward on revocation between takeoff and first air sample',async()=>{
  const ctl=new AbortController(),keys={jump:false,forward:false},writes=[];
  const bot=Object.assign(new EventEmitter(),{health:20,getControlState:k=>keys[k],setControlState(k,v){keys[k]=v;writes.push([k,v]);},
    entity:{position:{x:.5,y:4.42,z:.5},velocity:{x:0,y:.33,z:0},onGround:false,isCollidedHorizontally:false}});
  const motion=drive({bot,route,signal:ctl.signal,reserve:()=>true,edge:1,flight:flightWindow(),safe(){},fresh(){if(writes.length)ctl.abort();},
    release(){keys.jump=keys.forward=false;},log(){}});
  bot.emit('physicsTick');await expect(motion).rejects.toThrow();
  expect(keys).toEqual({jump:false,forward:false});expect(writes).not.toContainEqual(['forward',true]);
});
