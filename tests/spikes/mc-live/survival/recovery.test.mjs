import {it,expect} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {reclaim,previewGate} from './recovery.mjs';
const stack=(itemCount,itemId=36)=>itemCount?{itemCount,itemId,components:[],removeComponents:[]}:{itemCount:0};
const actor=17,anchor=[0,70,0],ids=[randomUUID(),randomUUID()];
const items=ids.map((id,i)=>({count:i?1:3,digest:createHash('sha256').update('forest-task64:oaks:v1:').update(Buffer.from(id.replaceAll('-',''),'hex')).digest('hex')}));
const meta=(entityId,n)=>({entityId,metadata:[{key:8,type:'item_stack',value:stack(n)}]});
function run(fault){
  const log=[],w=reclaim({actor,items,anchor,log:r=>log.push(r)}),emit=(name,p)=>w.receive(name,p);
  emit('window_items',{windowId:0,stateId:1,items:Array(46).fill(stack(0)),carriedItem:stack(fault==='cursor'?1:0)});
  for(let i=0;i<2;i++){
    emit('spawn_entity',{entityId:30+i,type:71,x:0,y:71,z:0,objectUUID:fault==='uuid'?randomUUID():ids[i]});
    emit('entity_metadata',meta(30+i,items[i].count));
    if(fault==='collision')emit('spawn_entity',{entityId:30+i,type:41});
  }
  if(fault==='merge'){emit('entity_metadata',meta(30,4));emit('entity_destroy',{entityIds:[31]});}
  let count=0;
  for(let i=0;i<(fault==='merge'?1:2);i++){
    const pickupItemCount=fault==='merge'||fault==='inflate'?4:items[i].count;
    emit('collect',{collectedEntityId:30+i,collectorEntityId:fault==='other'?18:actor,pickupItemCount});
    count+=pickupItemCount;emit('set_slot',{windowId:0,stateId:2+i,slot:36,item:stack(count,fault==='wrong'?333:36)});
    emit('entity_destroy',{entityIds:[30+i]});
  }
  expect(w.complete()).toBe(true);for(const id of ids)expect(JSON.stringify(log)).not.toContain(id);
}
it('requires both saved drop identities and authentic empty baseline → metadata → own collect → inbound final slot',()=>{
  run();run('merge');for(const fault of ['other','inflate','uuid','wrong','cursor','collision'])expect(()=>run(fault)).toThrow();
});
it('requires exactly button, horizontal pressure plate, no L recipe and final table, then exact removals',()=>{
  const gate=previewGate('oak');
  for(const [i,id]of [752,768,0,333].entries())gate.receive(i+2,0,stack(+!!id,id));
  expect(gate.authorized(5)).toBe(true);expect(gate.authorized(6)).toBe(false);
  for(let k=0;k<5;k++)gate.receive(6,k,stack(0));expect(gate.authorized(6)).toBe(true);
  for(const invalid of [stack(0),stack(4,947),stack(1,333),stack(2,752),{...stack(1,752),components:[{}]}])expect(()=>previewGate('oak').receive(2,0,invalid)).toThrow();
  const early=previewGate('oak');expect(early.authorized(2)).toBe(false);expect(()=>early.receive(3,0,stack(1,768))).toThrow();
});
