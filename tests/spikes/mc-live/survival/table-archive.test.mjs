import {it,expect} from 'vitest';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {recoveryProofs,previewGate} from './recovery.mjs';
import {clickGuard} from './wood.mjs';
const load=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const text=load('table-agent.ndjson'),server=load('table-server.txt');
const rows=text.trim().split('\n').map(JSON.parse),lines=server.trim().split('\n');
const before=JSON.parse(load('single-final.json')),after=JSON.parse(load('table-final.json'));
const {taskId}=rows[0],{session}=rows[1];
const sig=rows.filter(e=>e.stage==='witness');
function proof(validate,w){const {nonce,phase}=JSON.parse(w.payload);return validate({taskId,phase,nonce},w,w.start,w.end);}
it('authenticates five observations against all five server batches, preserving single-task scope',()=>{
  const validate=recoveryProofs(taskId,session);
  expect(sig.length).toBe(5);expect(lines.length).toBe(231);
  expect(createHash('sha256').update(server).digest('hex')).toBe('25f8b96a8e41d56c0e11b2a9cf78172e0a74581f486152e8041b56f8fde4b771');
  for(const [i,w] of sig.entries()){
    const v=proof(validate,w),batch=lines.slice(19+i*42,61+i*42);
    expect(v.tick).toBe([48507,48533,48551,48582,48603][i]);expect(v.pos).toEqual(before.pos);
    expect(batch.filter(l=>l.includes(`is ${v.tick} tick`))).toHaveLength(23);
    expect(batch.filter(l=>l.includes('online: FecProbe26'))).toHaveLength(12);
    const [{count,slot,item}]=v.inventory;expect(batch[6]).toContain(`[{count: ${count}, Slot: ${slot}b, id: "minecraft:${item}"}]`);
  }
  expect(()=>proof(validate,sig[0])).toThrow();
  expect(()=>proof(recoveryProofs(taskId,session),{...sig[0],payload:sig[0].payload.replace('48507','48508')})).toThrow();
  expect(()=>proof(recoveryProofs(taskId,session),{...sig[0],end:sig[0].start+501})).toThrow();
});
it('replays checks offline only: source, intermediate previews, consumption, result storage and final save',()=>{
  expect(createHash('sha256').update(text).digest('hex')).toBe('438da41502f2699c0481a3e90267333420e6b99faf886ab7ddbb6346a108cb96');
  expect(rows[2].slots).toEqual(Array.from({length:46},(_,i)=>i===36?[36,4]:null));expect(rows[2].cursor).toBeNull();
  expect(before.inventory).toEqual([{id:'minecraft:oak_planks',count:4,Slot:0}]);
  const check=clickGuard('oak','postTable',true),grid=previewGate('oak');let clicks=0,state=1;
  for(const {stage,packet:p} of rows){
    if(stage==='craft-click'){
      expect(grid.authorized(clicks)).toBe(true);expect(p.stateId).toBe(state);
      // Stored clicks are post-normalization: missing optional HashedSlot is null.
      const lift=item=>item===null?{itemCount:0,components:[],removeComponents:[]}:item;
      expect(check({...p,cursorItem:lift(p.cursorItem),changedSlots:p.changedSlots.map(s=>({...s,item:lift(s.item)}))})).toEqual(p);clicks++;
    }
    if(stage==='craft-packet'){expect(p.stateId).toBe(++state);grid.receive(clicks,p.slot,p.item);}
  }
  expect([clicks,state]).toEqual([7,13]);expect(rows.at(-2).status).toBe('confirmed');
  expect(rows.at(-1)).toMatchObject({ended:true,finished:true,aborted:false});
  expect(after).toMatchObject({health:20,ground:1,pos:before.pos,inventory:[{Slot:9,id:'minecraft:crafting_table',count:1}],items:[],enderItems:[]});
});
