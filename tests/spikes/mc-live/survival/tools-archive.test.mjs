import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {certify,continuationKey} from './tool-agent.mjs';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const prior=JSON.parse(read('table-final.json'));
function archive(name,actor,total,key){
  const rows=read(name+'-agent.ndjson').trim().split('\n').map(s=>JSON.parse(s));
  const select=stage=>rows.filter(r=>r.stage===stage);
  const witnesses=select('witness').filter(w=>w.signature);
  expect(witnesses).toHaveLength(total);expect(select('actor')).toEqual([{stage:'actor',entity:actor}]);
  const nonces=new Set();let last=0;
  const frames=witnesses.map(w=>{
    const {phase,nonce,blocks}=JSON.parse(w.payload),req={taskId:rows[0].taskId,phase,nonce,blocks};
    const r=certify(req,w,w.start,w.end,actor,key);
    expect(r.matches.every(Boolean)).toBe(true);expect(r.tick).toBeGreaterThan(last);last=r.tick;nonces.add(nonce);
    expect(()=>certify({...req,phase:'altered'},w,w.start,w.end,actor,key)).toThrow();
    return r;
  });
  expect(nonces.size).toBe(total);
  for(const f of frames.filter(r=>r.phase==='beforeDig')){
    const mined=frames[frames.indexOf(f)+1];expect(mined.phase).toBe('mined');
    expect(mined.blocks).toEqual([{...f.blocks[0],name:'air'}]);
  }
  for(const k of select('collect')){
    expect(k.actor).toBe(actor);expect(k.n).toBe(1);
    expect(select('drop-stack').some(r=>r.id===k.id&&r.n===1)).toBe(true);
  }
  const saved=JSON.parse(read(name+'-final.json'));
  expect(saved).toMatchObject({health:20,ground:1,enderItems:[],items:[],players:1});
  return {rows,frames,select,saved,frame:p=>frames.find(r=>r.phase===p),journal:read(name+'-journal.txt')};
}
const a=archive('tools',99,40),b=archive('quarry',98,19,continuationKey);
const inventory=s=>s.inventory.map(i=>({slot:i.Slot,item:i.id.slice(10),count:i.count,...(i.id.endsWith('_pickaxe')?{damage:i.components?.['minecraft:damage']??0}:{})}));
it('starts with the previous real bench; preserves the rejected observer batch after the first cobble',()=>{
  expect(a.frames[0].inventory).toEqual(inventory(prior));expect(a.frames[0].pos).toEqual(prior.pos);
  expect(a.frame('timber').inventory).toContainEqual({slot:0,item:'oak_log',count:2});
  expect(a.frame('placed').blocks).toEqual([{x:-3,y:97,z:10,name:'crafting_table'}]);
  expect(a.frame('wood').inventory).toContainEqual({slot:0,item:'wooden_pickaxe',count:1,damage:0});
  expect(a.select('click')).toHaveLength(28);expect(a.select('collect')).toHaveLength(11);
  expect(a.frames.at(-1).inventory[0].damage).toBe(1);
  expect(a.select('witness').at(-1)).toMatchObject({error:'unverified',reason:'decode'});
  expect(a.journal).toContain('FecProbe26 has made the advancement [Stone Age]');
  expect(a.rows.at(-1)).toMatchObject({ended:true,done:false,queries:41,effects:18});
  expect(inventory(a.saved)).toEqual(a.select('stopped')[0].inventory);
});
it('two new stone faces only; signed inventory confirms the exact upgrade across close and save',()=>{
  expect(b.frames[0].inventory).toEqual(inventory(a.saved));expect(b.frames[0].pos).toEqual(a.saved.pos);
  const stones=[...a.frames,...b.frames].filter(f=>f.phase==='beforeDig'&&f.blocks[0].name==='stone');
  expect(stones.map(f=>f.inventory[0].damage)).toEqual([0,1,2]);
  expect(new Set(stones.map(f=>JSON.stringify(f.blocks[0]))).size).toBe(3);
  expect(b.select('collect')).toHaveLength(2);expect(b.select('click')).toHaveLength(9);
  const pre=b.frame('stoneCollected').inventory;expect(b.frame('openBench').inventory).toEqual(pre);
  expect(pre).toContainEqual({slot:3,item:'cobblestone',count:3});expect(pre).toContainEqual({slot:11,item:'stick',count:2});
  const post=pre.filter(i=>i.item!=='stick').map(i=>i.slot===3?{slot:3,item:'stone_pickaxe',count:1,damage:0}:i);
  expect(post[0]).toEqual({slot:0,item:'wooden_pickaxe',count:1,damage:3});
  for(const phase of ['stone','closedBench','complete'])expect(b.frame(phase).inventory).toEqual(post);
  expect(b.saved.pos).toEqual(b.frame('complete').pos);expect(b.frame('complete').noItemWithin8).toBe(true);
  expect(inventory(b.saved)).toEqual(post);expect(b.journal).toContain('FecProbe26 has made the advancement [Getting an Upgrade]');
  expect(b.rows.at(-1)).toMatchObject({ended:true,done:true,queries:19,effects:5});
});
