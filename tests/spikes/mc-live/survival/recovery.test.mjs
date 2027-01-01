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
it('allows only an intact four-plank saved stack and a single matching pickup in a clean new session',()=>{
  function attempt(fault){
    const digest=createHash('sha256').update('forest-task66:one-oak-stack:v1:').update(Buffer.from(ids[0].replaceAll('-',''),'hex')).digest('hex');
    const source={digest,count:4};
    const w=reclaim({actor,items:[source],anchor,log(){},single:true}),emit=(name,p)=>w.receive(name,p);
    const grid=Array(46).fill(stack(0));if(fault==='dirty')grid[3]=stack(1);
    emit('window_items',{windowId:0,stateId:1,items:grid,carriedItem:stack(0)});
    const drop={entityId:88,type:71,x:0,y:70,z:0,objectUUID:ids[fault==='foreign'?1:0]};
    emit('spawn_entity',drop);emit('entity_metadata',meta(88,fault==='short'?3:4));
    if(fault==='merge')emit('entity_metadata',meta(88,5));
    if(fault==='two')emit('spawn_entity',{...drop,entityId:89});
    if(fault==='partial')emit('collect',{collectorEntityId:actor,collectedEntityId:88,pickupItemCount:1});
    if(fault==='missing')return w.complete();
    emit('collect',{collectorEntityId:actor,collectedEntityId:88,pickupItemCount:4});
    emit('entity_destroy',{entityIds:[88]});emit('set_slot',{windowId:0,stateId:2,slot:36,item:stack(fault==='weak'?3:4)});
    return w.complete();
  }
  expect(attempt()).toBe(true);expect(attempt('missing')).toBe(false);
  for(const k of ['dirty','foreign','short','merge','two','partial','weak'])expect(()=>attempt(k)).toThrow();
});
