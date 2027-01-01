// Private launcher only. A single consent covers this finite chain, never a
// retry, second login, synthetic proof, creative inventory or console input.
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {inspect,settings} from '../candidate.mjs';
import {reserveJoin,joinReadiness,corridorPose} from '../face.mjs';
import {settled} from '../wire.mjs';
import {bundle,publicKey} from './bundle.mjs';
import {proofs,edgeOf} from './proofs.mjs';
import {selectTree,requireThat as check,clearColumn,inventory} from './wood.mjs';
import {craftOnce} from './craft.mjs';

let opened=false;
const inventoryPackets=new Set(['login','window_items','set_slot','set_player_inventory','set_cursor_item','open_window','respawn','transfer','start_configuration']);
export async function woodField({root,port,log,reserve,query,permission,database}){
  check(!opened&&port===35578&&typeof log==='function'&&typeof query==='function'&&typeof reserve==='function'
    &&permission instanceof AbortSignal&&!permission.aborted&&typeof database==='string','closed');opened=true;
  const {api,Vec3}=await inspect(root);
  const {capture,gather,sha256}=await bundle();log({stage:'bundle',sha256});
  const ctl=new AbortController(),signal=AbortSignal.any([ctl.signal,permission,AbortSignal.timeout(115000)]);
  const cancel=()=>ctl.abort();reserveJoin(signal,reserve);
  const bot=api.createBot({...settings,host:'127.0.0.1',port});
  const release=()=>{bot.clearControlStates?.();bot.stopDigging?.();};
  signal.addEventListener('abort',release,{once:true});process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
  const ready=joinReadiness(),baseline=[];
  let identified=false,spawned=false,positioned=false,closing=false,ended=false,wire,issued=false,stopped=false,crafting=false,menu=false;
  const report=()=>ready.report({identified,spawned,positioned,grounded:bot.entity?.onGround===true,
    inventory:baseline.some(([name])=>name==='window_items'),clock:Number.isInteger(bot.time?.timeOfDay)},bot.game?.difficulty);
  for(const name of ['error','death','windowOpen','respawn','kicked'])bot.on(name,cancel);
  bot.on('end',()=>{ended=true;if(!closing)cancel();});
  bot.on('spawn',()=>{if(spawned)cancel();spawned=true;});
  bot.on('forcedMove',()=>{if(positioned)cancel();positioned=true;});
  bot._client.on('packet',(p,{state,name})=>{
    try{
      ready.receive(state,name,p);if(ready.invalid)cancel();
      if(state==='login'&&name==='success'){if(identified||p.username!==settings.username)cancel();else identified=true;}
      if(['add_resource_pack','resource_pack_send','transfer','respawn','open_window','start_configuration'].includes(name))cancel();
      if(state!=='play')return;
      if(!wire){
        if(inventoryPackets.has(name)){check(baseline.length<100,'baseline-overflow');baseline.push([name,structuredClone(p)]);}
        return;
      }
      if(crafting){
        if(['collect','close_window','set_player_inventory','set_cursor_item','window_items'].includes(name)
          ||(name==='set_slot'&&!menu)||name==='login')cancel();
        return;
      }
      wire.receive(name,p);if(wire.summary().invalid)cancel();
      if(issued&&['collect','set_slot','set_player_inventory','block_change','entity_metadata','spawn_entity'].includes(name)){
        const s=p.item??p.contents??p.metadata?.find(m=>m.key===8&&m.type==='item_stack')?.value;
        if(name==='collect'||p.location||s||p.type===71)log({packet:name,collector:p.collectorEntityId,drop:p.collectedEntityId,
          picked:p.pickupItemCount,entity:p.entityId,xyz:p.location??(p.x==null?undefined:[p.x,p.y,p.z]),state:p.type,
          slot:p.slot??p.slotId,item:s?.itemId,count:s?.itemCount});
      }
    }catch{cancel();}
  });
  const clear=()=>!bot.targetDigBlock&&['forward','back','left','right','sprint','sneak','jump'].every(k=>!bot.getControlState(k));
  const pos=()=>bot.entity.position;
  const read=(...xyz)=>bot.blockAt(new Vec3(...xyz),false)?.name;
  const still=async stop=>{
    release();const origin=pos().clone(),start=performance.now(),samples=[];
    const tick=()=>samples.push({ms:performance.now()-start,grounded:bot.entity.onGround,clear:clear(),
      speed:Math.hypot(bot.entity.velocity.x,bot.entity.velocity.z),distance:origin.distanceTo(pos())});
    bot.on('physicsTick',tick);
    try{await wait(550,undefined,{signal:stop});}finally{bot.off('physicsTick',tick);}
    check(clear()&&settled(samples,performance.now()-start),'unsettled');
    log({stage:'stationary',ticks:samples.length,pos:pos().clone()});
  };
  let watch;
  try{
    const until=performance.now()+10000;
    while(!report().ready){check(performance.now()<until,'join-timeout');await wait(50,undefined,{signal});}
    log({stage:'ready',...report(),day:bot.time.timeOfDay});await still(signal);
    const p=pos().clone();const observed=new Map();
    const selection=selectTree([p.x,p.y,p.z],(...xyz)=>{const b=read(...xyz);observed.set(String(xyz),b??null);return b;});
    log({stage:'search',position:p,observed:Object.fromEntries(observed),selection});check(selection,'no-safe-tree');
    const {wood,path,target}=selection,block=wood+'_log',point=new Vec3(...target),end=path.at(-1);
    const center=a=>new Vec3(...a).offset(.5,0,.5);
    wire=capture(point,{block});for(const [name,packet] of baseline)wire.receive(name,packet);
    check(wire.ready&&bot.registry.blocksByName[block].defaultState===(wood==='oak'?137:143)
      &&bot.registry.itemsByName[block].id===(wood==='oak'?134:136),'missing-baseline');
    log({stage:'selection',entity:wire.player,mode:bot.game.gameMode,difficulty:report().difficulty,block,target,path,before:0});
    const validate=proofs({...selection,entity:wire.player,publicKey});
    let edge=0,last=0,requested=0,walking=false,unconfirmed=false;
    function fresh(){signal.throwIfAborted();check(performance.now()-requested<=500,'expired-input');}
    function safe(phase){
      signal.throwIfAborted();const day=bot.time.clocks[bot.game.dimension];
      const route=edgeOf(path,edge);
      check(wire.ready&&bot._client.username===settings.username&&bot.entity.id===wire.player&&bot.version==='26.1'
        &&bot.protocolVersion===775&&bot.game.dimension==='overworld'&&bot.game.gameMode==='survival'&&!bot.currentWindow
        &&bot.health===20&&report().ready&&bot.time.doDaylightCycle===true&&!bot.entity.isInWater&&!bot.entity.isInLava
        &&Number.isFinite(day?.rate)&&day.rate>0&&Number.isSafeInteger(day.totalTicks)&&day.totalTicks>=0&&day.totalTicks%24000<12500
        &&Number.isInteger(bot.time.timeOfDay)&&bot.time.timeOfDay>=0&&bot.time.timeOfDay<12500
        &&bot.entity.onGround&&corridorPose(pos(),route)&&clearColumn(route.origin,read)&&clearColumn(route.stand,read)
        &&!['sneak','jump','back','left','right','sprint'].some(k=>bot.getControlState(k))
        &&(walking?!bot.targetDigBlock:!bot.getControlState('forward')&&(unconfirmed||clear())),'changed-session');
      check(!Object.values(bot.entities).some(e=>e.id!==bot.entity.id&&e.position.distanceTo(pos())<8
        &&!(unconfirmed&&e.name==='item'&&e.position.distanceTo(center(target))<2)),'interference');
      check(read(target[0],target[1]+1,target[2])===block&&read(target[0],target[1]+2,target[2])===block,'changed-trunk');
      if(!unconfirmed)check(read(...target)===(stopped?'air':block),'target-changed');
      if(stopped)check(wire.summary().complete&&pos().distanceTo(center(end))<=.2,'pickup-changed');
      if(phase){
        const items=bot.inventory.items().map(i=>({item:i.name,count:i.count,slot:i.slot>=36?i.slot-36:i.slot}));
        check(inventory(phase,wood,items)&&!bot.inventory.selectedItem&&bot.inventory.slots.slice(0,9).every(i=>!i),'wrong-inventory');
      }
    }
    watch=()=>{try{safe();}catch(e){log({stage:'guard',error:e.message});cancel();}};
    const witness=async (phase,nonce=randomBytes(32).toString('hex'))=>{
      if(performance.now()-last<70)await wait(70-(performance.now()-last),undefined,{signal});
      safe(phase);const req={nonce,phase,...edgeOf(path,edge),target,wood};
      const start=Date.now(),mono=performance.now();requested=mono;const reply=await query(req,signal);last=performance.now();
      const end=Date.now();log({stage:'witness',start,end,...reply});
      check(last-mono<=500,'witness-timeout');const r=validate(req,reply,start,end);safe(phase);
      check(pos().distanceTo(new Vec3(...r.pos))<.025,'anchor-mismatch');return {r,reply};
    };
    const observe=async phase=>(await witness(phase)).r;
    safe('walk');bot.on('physicsTick',watch);
    for(edge=0;edge<Math.max(1,path.length-1);edge++){
      const {origin,stand}=edgeOf(path,edge);const aim=center(stand);
      const f=await observe('walk');check(pos().distanceTo(center(origin))<=.2,'wrong-start');
      if(path.length===1)break;
      check(reserve('turn'+edge)===true&&Date.now()-f.at<=500,'spent-turn');
      fresh();await bot.lookAt(aim.offset(0,1.62,0),true);await wait(120,undefined,{signal});
      const before=await observe('walk');const dx=stand[0]-origin[0],dz=stand[2]-origin[2];
      const heading=()=>-Math.sin(bot.entity.yaw)*dx-Math.cos(bot.entity.yaw)*dz;
      check(heading()>.97&&-Math.sin(before.rotation[0]*Math.PI/180)*dx+Math.cos(before.rotation[0]*Math.PI/180)*dz>.97,'wrong-heading');
      check(reserve('walk'+edge)===true&&Date.now()-before.at<=500,'spent-walk');
      const samples=[];walking=true;
      try{
        fresh();bot.setControlState('forward',true);
        while(samples.length<6){
          await new Promise((resolve,reject)=>{
            const done=()=>{clearTimeout(timer);resolve();};
            const timer=setTimeout(()=>{bot.off('physicsTick',done);reject(Error('motion-timeout'));},100);
            bot.once('physicsTick',done);
          });
          safe('walk');check(heading()>.97&&bot.getControlState('forward'),'steering');
          samples.push(pos().clone());if(pos().distanceTo(aim)<=.33)break;
        }
      }finally{release();walking=false;log({stage:'released',edge,samples,clear:clear()});}
      check(pos().distanceTo(aim)<=.33,'hold-limit');await wait(300,undefined,{signal});await still(signal);
      const after=await observe('walk');check(after.tick>before.tick&&pos().distanceTo(aim)<=.2,'not-arrived');
    }
    edge=Math.max(0,path.length-2);
    const facing=point.offset(.5+.48*(end[0]-target[0]),.5,.5+.48*(end[2]-target[2]));
    safe('walk');check(performance.now()-last<=400&&reserve('aim')===true,'aim-spent');
    fresh();await bot.lookAt(facing,true);await wait(140,undefined,{signal});await observe('aim');
    const audit=after=>{safe(after?'postMine':'preMine');check(pos().distanceTo(center(end))<=.2&&clear(),'not-stationary');};
    const wireComplete=()=>!signal.aborted&&issued&&stopped&&clear()&&wire.summary().complete;
    async function execute(stop,recheck){
      stop.throwIfAborted();recheck();const hit=bot.blockAtCursor(4);
      check(hit?.position.equals(point)&&hit.name===block&&bot.canDigBlock(hit)&&hit.stateId===bot.registry.blocksByName[block].defaultState
        &&!issued&&reserve('dig')===true,'dig-blocked');
      wire.begin(bot.entity.id);recheck();log({stage:'dig-intent',target,block,face:hit.face});
      check([2,3,4,5].includes(hit.face),'not-side');
      const original=bot._client.write;let started=false,finished=false;
      bot._client.write=function(name,p){
        if(name!=='block_dig')return original.call(this,name,p);
        check(p.location.equals(point)&&!finished,'dig-scope');
        if(p.status===0){check(!started,'repeated-start');started=true;}
        else {check(started&&(p.status===1||p.status===2),'dig-transition');finished=true;}
        // With forceLook='ignore' the plugin defaults to TOP. Use the actual
        // first side hit, retaining the independently witnessed orientation.
        log({stage:'dig-packet',status:p.status,face:hit.face,target});
        if(p.status!==1){stop.throwIfAborted();if(p.status===0)fresh();}
        return original.call(this,name,{...p,face:hit.face});
      };
      recheck();fresh();issued=true;unconfirmed=true;
      try{await bot.dig(hit,'ignore');}finally{bot._client.write=original;}
      check(started,'missing-dig');while(!wire.summary().complete)await wait(20,undefined,{signal:stop});
      await still(stop);stopped=true;unconfirmed=false;audit(true);
    }
    await gather({target,block,entity:wire.player,before:0,signal,wireComplete,execute,audit,release,log,database,
      query:async req=>(await witness(issued?'postMine':'preMine',req.nonce)).reply});
    audit(true);crafting=true;
    for(const phase of ['postPlanks','postTable'])await craftOnce({bot,signal,phase,wood,reserve,observe,log,safe,fresh,
      active:value=>{menu=value;}});
    safe('postTable');log({stage:'complete',wood,steps:path.length-1});
  }finally{
    if(watch)bot.off('physicsTick',watch);release();closing=true;if(!ended)bot.end('lab-stop');
    for(let i=0;i<100&&!ended;i++)await wait(20);if(!ended)bot._client.socket?.destroy();
    process.off('SIGINT',cancel);process.off('SIGTERM',cancel);
    log({stage:'closed',issued,ended,stopped,evidence:wire?.summary(),aborted:signal.aborted});check(ended&&!signal.aborted,'uncertain-close');
  }
}
