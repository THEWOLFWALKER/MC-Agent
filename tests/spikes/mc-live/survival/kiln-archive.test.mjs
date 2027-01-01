import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {certify,kilnKey,shaftKey,deepKey} from './tool-agent.mjs';
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
export function session(name,key,count){
  const rows=read(name+'-agent.ndjson').trim().split('\n').map(line=>JSON.parse(line));
  const events=s=>rows.filter(r=>r.stage===s),saved=JSON.parse(read(name+'-final.json'));
  const actor=events('actor')[0].entity,used=new Set();let tick=-1;
  const frames=events('witness').map(w=>{
    const {phase,nonce,blocks}=JSON.parse(w.payload),req={taskId:rows[0].taskId,phase,nonce,blocks};
    const r=certify(req,w,w.start,w.end,actor,key);
    expect(r.matches.every(Boolean)&&r.food>=12&&r.tick>tick&&!used.has(nonce)).toBe(true);
    if(r.furnace)expect(blocks).toContainEqual({x:r.furnace.x,y:r.furnace.y,z:r.furnace.z,name:'furnace'});
    tick=r.tick;used.add(nonce);return r;
  });
  expect(frames).toHaveLength(count);expect(saved).toMatchObject({health:20,ground:1,players:1,enderItems:[],food:frames.at(-1).food});
  expect(saved.pos).toEqual(frames.at(-1).pos);
  const inventory=saved.inventory.map(i=>({slot:i.Slot,item:i.id.slice(10),count:i.count,...(i.id.endsWith('_pickaxe')?{damage:i.components?.['minecraft:damage']??0}:{})}));
  return {rows,frames,inventory,events,saved,frame:p=>frames.find(f=>f.phase===p)};
}
it('links actual furnace input, heat progress, product and stopped session without crediting later cursor clicks',()=>{
  const a=session('kiln',kilnKey,74);
  expect(a.frame('supplies').inventory).toContainEqual({slot:5,item:'cobblestone',count:9});
  expect(a.frame('furnace').inventory).toContainEqual({slot:5,item:'cobblestone',count:1});
  expect(a.frame('placed').furnace.inventory).toEqual([]);
  expect(a.frame('loadedFuel').furnace.inventory).toEqual([{slot:1,item:'oak_planks',count:1}]);
  const burning=a.frames.filter(r=>['ignition','cooking'].includes(r.phase)).map(r=>r.furnace);
  expect(burning[0].inventory).toEqual([{slot:0,item:'oak_log',count:1}]);
  expect(burning.map(f=>f.cookProgress)).toEqual([6,47,88,129,170,0]);
  expect(burning.map(f=>f.burnRemaining)).toEqual([295,254,213,172,131,90]);
  expect(burning.at(-1).inventory).toEqual([{slot:2,item:'charcoal',count:1}]);
  expect(a.frame('product').inventory).toContainEqual({slot:9,item:'charcoal',count:1});
  expect(a.frames.at(-1).furnace.inventory).toEqual([]);
  expect(a.events('protocol-stop')).toEqual([{stage:'protocol-stop',reason:'occupied-cursor'}]);
  expect(a.events('click').filter(c=>c.kind==='boards').map(c=>c.packet.slot)).toEqual([40,1]);
  expect(a.saved.items).toEqual([{id:'minecraft:oak_log',count:1}]);
  expect(a.inventory).toEqual(a.frames.at(-1).inventory.filter(i=>i.item!=='oak_log'));
  expect(a.saved.furnace).toMatchObject({Items:[],lit_time_remaining:71,cooking_time_spent:0});
});
it('records a bounded unsuccessful ore search, not proof of absence of concealed veins',()=>{
  const b=session('shaft',shaftKey,189);
  expect(b.frame('baseInventory').inventory).toContainEqual({slot:4,item:'oak_log',count:1});
  expect(b.frame('sticks').inventory).toContainEqual({slot:10,item:'stick',count:4});
  const digs=b.frames.filter(f=>f.phase==='beforeDig');
  expect(digs).toHaveLength(38);expect(digs.every(f=>f.blocks[0].name==='stone')).toBe(true);
  expect(b.events('step')).toHaveLength(54);expect(b.frame('explored').pos.map(Math.floor)).toEqual([-30,94,11]);
  expect(b.inventory).toEqual(b.frame('complete').inventory);expect(b.saved.items).toEqual([]);
  expect(b.inventory).toContainEqual({slot:3,item:'stone_pickaxe',count:1,damage:47});
  expect(b.inventory).toContainEqual({slot:5,item:'cobblestone',count:39});
  expect(b.inventory.some(i=>['coal','raw_iron','iron_ingot'].includes(i.item))).toBe(false);
});
it('links two torch placements to a spare pick and the safe return from the lit stair without iron',()=>{
  const c=session('deep',deepKey,123);
  expect(c.frame('charTorch').inventory).toContainEqual({slot:6,item:'torch',count:4});
  expect(c.frames.filter(f=>f.phase==='placed').map(f=>f.blocks[0])).toEqual([
    {x:-6,y:94,z:11,name:'torch'},{x:-6,y:89,z:6,name:'torch'}]);
  expect(c.frame('turnAround').pos.map(Math.floor)).toEqual([-6,86,3]);
  expect(c.events('unsafe-face')).toHaveLength(1);expect(c.events('step')).toHaveLength(22);
  expect(c.frame('complete').pos.map(Math.floor)).toEqual([-3,97,11]);
  expect(c.inventory).toEqual(c.frame('complete').inventory);
  expect(c.inventory.filter(i=>i.item==='stone_pickaxe').map(i=>i.damage)).toEqual([78,0]);
  expect(c.inventory).toContainEqual({slot:6,item:'torch',count:2});
  expect(c.inventory.some(i=>['coal','raw_iron','iron_ingot','iron_pickaxe'].includes(i.item))).toBe(false);
});
