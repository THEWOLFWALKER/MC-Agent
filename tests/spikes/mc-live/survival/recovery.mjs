import {createHash,createPublicKey,verify} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {requireThat as check} from './wood.mjs';
const pub='MCowBQYDK2VwAyEAqvzaqC8/V4GnTC6h9g1Ivw5IUBqVH+NZMTWmso1/SB4=';
const key=createPublicKey({key:Buffer.from(pub,'base64'),type:'spki',format:'der'});
export const anchor=[-2.4997193032818115,97,11.571176723423221];
export const near=(p,r=.025)=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite)&&Math.hypot(...p.map((v,i)=>v-anchor[i]))<r;
const empty=v=>v?.itemCount===0&&v.itemId==null;
const stack=(s,id,n)=>s?.itemId===id&&s.itemCount===n&&s.components?.length===0&&s.removeComponents?.length===0;
export function reclaim({actor,items,anchor,log,single=false}){
  check(single?items.length===1&&items[0].count===4:items.length===2&&items.map(s=>s.count).sort().join()==='1,3'&&new Set(items.map(s=>s.digest)).size===2,'wrong-initial');
  const domain=single?'forest-task66:one-oak-stack:v1:':'forest-task64:oaks:v1:';
  const seen=new Map();let initial=false,picked=0,received=0,state=-1,failed=false,merged=false;
  const ready=()=>seen.size===items.length&&[...seen.values()].every(s=>s.initial);
  function receive(name,p){
    check(!failed,'revoked');failed=true;
    if(name==='window_items'){
      check(!initial&&p.windowId===0&&Number.isSafeInteger(p.stateId)&&p.stateId>=0&&p.items.length===46&&p.items.every(empty)&&empty(p.carriedItem),'dirty-window');
      initial=true;state=p.stateId;log({stage:'empty',state,slots:46,cursor:0});
    }
    if(name==='spawn_entity')check(!seen.has(p.entityId)&&p.entityId!==actor,'reused-id');
    if(name==='spawn_entity'&&p.type===71&&Math.hypot(p.x-anchor[0],p.y-anchor[1],p.z-anchor[2])<8){
      check(Math.hypot(p.x-anchor[0],p.y-anchor[1],p.z-anchor[2])<1.5&&seen.size<items.length&&p.entityId!==actor&&!seen.has(p.entityId),'unexpected-item');
      check(typeof p.objectUUID==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.objectUUID),'object-id');
      const digest=createHash('sha256').update(domain).update(Buffer.from(p.objectUUID.replaceAll('-',''),'hex')).digest('hex');
      const source=items.find(s=>s.digest===digest);check(source&&![...seen.values()].some(s=>s.digest===digest),'unmatched-drop');
      seen.set(p.entityId,{digest,count:source.count});log({stage:'drop',id:p.entityId,digest,pos:[p.x,p.y,p.z]});
    }
    if(name==='entity_metadata'&&seen.has(p.entityId)){
      const s=seen.get(p.entityId);
      for(const m of p.metadata.filter(m=>m.key===8)){
        check(m.type==='item_stack'&&!s.gone&&!s.taken&&stack(m.value,36,m.value.itemCount),'foreign-item');
        if(m.value.itemCount!==s.count){
          check(!single&&!merged&&ready()&&!picked&&m.value.itemCount===4,'unbound-merge');
          merged=true;s.count=4;
        }
        s.initial=true;log({stage:'metadata',id:p.entityId,item:36,count:s.count});
      }
    }
    if(name==='collect'){
      const s=seen.get(p.collectedEntityId);
      check(initial&&ready()&&p.collectorEntityId===actor&&s&&!s.gone&&!s.taken&&s.count===p.pickupItemCount&&picked+s.count<=4
        &&(!merged||s.count===4&&[...seen.values()].some(row=>row.gone)),'foreign-pickup');
      s.taken=true;picked+=s.count;log({stage:'collect',actor,drop:p.collectedEntityId,count:s.count});
    }
    if(name==='entity_destroy')for(const id of p.entityIds.filter(k=>seen.has(k))){
      const s=seen.get(id);check(!s.gone&&s.initial,'despawn');s.gone=true;log({stage:'gone',id});
    }
    if(name==='set_slot'&&p.slot===0&&!picked&&empty(p.item)){
      check(p.windowId===0&&Number.isSafeInteger(p.stateId)&&p.stateId>state,'invalid-grid');
      state=p.stateId;log({stage:'empty-result',state});
    }else if(name==='set_slot'){
      check(initial&&p.windowId===0&&p.slot===36&&Number.isSafeInteger(p.stateId)&&p.stateId>state&&p.item.itemCount>received
        &&p.item.itemCount<=picked&&(!single||p.item.itemCount===4)&&stack(p.item,36,p.item.itemCount),'foreign-slot');
      state=p.stateId;received=p.item.itemCount;log({stage:'stack',state,slot:36,count:received,item:36});
    }
    check(!['set_cursor_item','set_player_inventory','open_window','close_window','respawn','transfer','start_configuration'].includes(name),'menu-reset');
    failed=false;
  }
  return {receive,complete:()=>!failed&&ready()&&received===4&&picked===4&&[...seen.values()].every(s=>s.gone)};
}
// 26.1 inventory order 1,2,3,4. Two pieces are horizontal, not sticks.
export function previewGate(wood){
  check(['oak','birch'].includes(wood),'unknown-grid');
  const expected=wood==='oak'?[752,768,0,333]:[754,770,0,333];
  let n=0,failed=false,results=0;const clear=new Set();
  const consume=[0,expected[1],expected[0],0];
  return {
    receive(clicks,slot,item){
      check(!failed,'revoked-grid');failed=true;
      if(clicks===6){
        check(n===4&&Number.isInteger(slot)&&slot>=0&&slot<=4,'wrong-removal');
        if(slot===0){
          const id=consume[results];check(results<4&&(id?stack(item,id,1):empty(item)),'wrong-consumption');results++;
        }else{check(!clear.has(slot)&&empty(item),'wrong-removal');clear.add(slot);}
      }else{
        check(n<4&&slot===0&&clicks===n+2&&(expected[n]?stack(item,expected[n],1):empty(item)),'wrong-preview');n++;
      }
      failed=false;
    },
    authorized(clicks){return !failed&&(clicks<2||clicks<=5&&clicks===n+1||clicks===6&&clear.size===4&&(results===1||results===4));}
  };
}
export function recoveryProofs(taskId,entity){
  const phases=['preTable','preTable','preTable','postTable','postTable'];let previous,spent=false;
  const nonces=new Set();
  return (req,w,start,end)=>{
    check(!spent,'revoked-proof');spent=true;
    check(req.taskId===taskId&&req.phase===phases.shift()&&!nonces.has(req.nonce)&&/^[a-f0-9]{64}$/.test(req.nonce),'scope');nonces.add(req.nonce);
    check(typeof w.payload==='string'&&w.payload.length<4096&&verify(null,Buffer.from(w.payload),key,Buffer.from(w.signature,'base64')),'bad-proof');
    const r=JSON.parse(w.payload);
    check(r.nonce===req.nonce&&r.taskId===taskId&&r.phase===req.phase&&r.player==='FecProbe26'&&r.entity===entity
      &&r.dimension==='minecraft:overworld'&&r.world==='lab-survival-261'&&Number.isSafeInteger(r.at)&&r.at>=start&&r.at<=end&&end-start<=500
      &&Number.isSafeInteger(r.tick)&&(!previous||r.tick>=previous.tick+4&&equal(r.rotation,previous.rotation)),'stale-proof');
    check(near(r.pos)&&r.pos[1]===97&&r.health===20&&r.ground===true&&r.noItemWithin8===true
      &&r.rotation.length===2&&r.rotation.every(Number.isFinite)&&r.motion.length===3&&r.motion.every(Number.isFinite)
      &&Math.hypot(r.motion[0],r.motion[2])<.02&&Math.abs(r.motion[1])<.1,'unstable');
    check(r.support==='grass_block'&&r.targetSupport==='dirt'&&r.above===r.above2&&r.above==='oak_log'
      &&[r.block,r.feet,r.head,r.overhead].every(s=>s==='air'),'changed-world');
    check(equal(r.inventory,[req.phase==='preTable'?{slot:0,item:'oak_planks',count:4}:{slot:9,item:'crafting_table',count:1}]),'inventory');
    previous=r;spent=false;return r;
  };
}
