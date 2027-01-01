import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {stair,moveDecision} from './stair.mjs';
const terrain=JSON.parse(gunzipSync(readFileSync(new URL('wood-terrain.json.gz',import.meta.url))));
it('chooses only supported one-step descents and leaves at least two intact supports under every step',()=>{
  const get=([x,y,z])=>terrain.columns[[x,z]]?.[y-terrain.y0];
  const p=stair([-3,97,11],get);expect(p.length).toBe(3);
  expect(p.map(i=>i.foot[1])).toEqual([96,95,94]);
  for(const step of p){expect(get(step.support)).toMatch(/^(dirt|stone)$/);expect(step.digs.every(a=>a[1]>=step.foot[1])).toBe(true);}
  for(const name of ['water','sand','gravel','lava','air',null])expect(stair([-3,97,11],a=>a[1]===94?name:get(a))).toEqual([]);
  const dug=p.flatMap(s=>s.digs).slice(0,-1).map(String);
  const resumed=stair([-3,97,11],a=>dug.includes(String(a))||get(a)==='leaf_litter'?'air':get(a));
  expect(resumed.flatMap(s=>s.digs)).toEqual([[-6,94,11]]);
});
it('coasts early downhill and rejects sidesteps, unsafe drops and sudden speed',()=>{
  const a={distance:.8,advance:.14,h:-.2,ground:false,side:.02,rise:-1,ticks:7};
  expect(moveDecision(a)).toBe('coast');expect(moveDecision({...a,h:-1,distance:1,advance:0,ground:true})).toBe('settled');
  for(const change of [{h:-1.2},{side:.27},{advance:.32},{ticks:50}])expect(()=>moveDecision({...a,...change})).toThrow();
});
