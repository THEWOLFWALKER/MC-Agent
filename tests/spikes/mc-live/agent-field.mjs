// Imported only by the operator's private launcher. No CLI, reconnect, key,
// command transport or attempt counter is exposed to the player or model.
import { setTimeout as wait } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { inspect, settings } from './candidate.mjs';
import { labBundle, pins } from './lab-bundle.mjs';
import { createPublicKey } from 'node:crypto';
import { monitor } from './resources.mjs';
import { reserveJoin, selectApproach, joinReadiness, corridorPose, allowedMotion, emptyBush } from './face.mjs';
import { capture, settled } from './wire.mjs';

const check=(ok,reason)=>{if(!ok)throw Error(reason);};
const inventoryPackets=new Set(['login','window_items','set_slot','set_player_inventory','set_cursor_item','open_window','respawn','transfer','start_configuration']);
let opened=false;
export async function agentField({root,port,log,reserve,query,permission,database,resources,paper}) {
  check(!opened && Number.isInteger(port) && port>1024 && port<=65535 && port!==25565 && typeof log==='function'
    && typeof database==='string' && typeof reserve==='function' && typeof query==='function' && permission instanceof AbortSignal && !permission.aborted,'lab-closed');
  opened=true;
  const {api,Vec3}=await inspect(root);
  check(paper===undefined || !resources && [1,2].includes(paper) && port===35577,'invalid-paper');
  const round=paper?paper+3:resources?.round??0;
  check(resources?[1,2,3].includes(round):!!paper || round===0,'invalid-round');
  const {gather,sha256}=await labBundle(round);
  log({stage:'bundle',sha256});
  const ctl=new AbortController();
  const cancel=()=>ctl.abort();
  const metrics=resources && monitor({...resources,key:createPublicKey({key:Buffer.from(pins[round],'base64'),format:'der',type:'spki'})},cancel);
  const signal=AbortSignal.any([ctl.signal,permission,AbortSignal.timeout(metrics?620000:30000)]);
  const actionLimit=setTimeout(cancel,30000);
  actionLimit.unref();
  reserveJoin(signal,reserve);
  const bot=api.createBot({...settings,host:'127.0.0.1',port});
  const release=()=>{ bot.clearControlStates?.();bot.stopDigging?.(); };
  signal.addEventListener('abort',release,{once:true});
  process.on('SIGTERM',cancel);process.on('SIGINT',cancel);
  let wire,spawned=false,identified=false,positioned=false,closing=false,ended=false,issued=false,stopped=false;
  const baseline=[];
  const readiness=joinReadiness();
  const report=()=>readiness.report({identified,spawned,positioned,grounded:bot.entity?.onGround===true,
    inventory:baseline.some(([name])=>name==='window_items'),clock:Number.isInteger(bot.time?.timeOfDay)},bot.game?.difficulty);
  for(const name of ['error','death','windowOpen','respawn','kicked'])bot.on(name,cancel);
  bot.on('end',()=>{ended=true;if(!closing)cancel();});
  bot.on('spawn',()=>{if(spawned)cancel();spawned=true;});
  bot.on('forcedMove',()=>{if(positioned)cancel();positioned=true;});
  bot._client.on('packet',(p,meta)=>{
    try {
      const name=meta.name;
      readiness.receive(meta.state,name,p);
      if(readiness.invalid)cancel();
      if(meta.state==='login' && name==='success'){
        if(identified || p?.username!==settings.username)cancel();
        else identified=true;
      }
      if(['add_resource_pack','resource_pack_send','transfer'].includes(name)) cancel();
      if(meta.state!=='play')return;
      if(!wire){
        if(inventoryPackets.has(name)){
          check(baseline.length<100,'baseline-overflow');baseline.push([name,structuredClone(p)]);
        }
        return;
      }
      wire.receive(name,p);
      if(wire.summary().invalid)cancel();
      if(issued && ['collect','set_slot','set_player_inventory','block_change','entity_metadata','spawn_entity'].includes(name)){
        const stack=p.item??p.contents??p.metadata?.find(m=>m.key===8 && m.type==='item_stack')?.value;
        if(name==='collect'||p.location||stack||p.type===71)log({packet:name,collector:p.collectorEntityId,drop:p.collectedEntityId,
          picked:p.pickupItemCount,entity:p.entityId,xyz:p.location??(p.x==null?undefined:[p.x,p.y,p.z]),state:p.type,
          slot:p.slot??p.slotId,item:stack?.itemId,count:stack?.itemCount});
      }
    }catch{cancel();}
  });
  const clear=()=>!bot.targetDigBlock && ['forward','back','left','right','sprint','sneak','jump'].every(k=>!bot.getControlState(k));
  const position=()=>bot.entity.position;
  const terrain=(...xyz)=>bot.blockAt(new Vec3(...xyz),false)?.name;
  const still=async stop=>{
    release();
    const pose=position().clone(),start=performance.now(),samples=[];
    const tick=()=>samples.push({ms:performance.now()-start,grounded:bot.entity.onGround,clear:clear(),
      speed:Math.hypot(bot.entity.velocity.x,bot.entity.velocity.z),distance:pose.distanceTo(position())});
    bot.on('physicsTick',tick);
    try{await wait(550,undefined,{signal:stop});}finally{bot.off('physicsTick',tick);}
    check(clear() && settled(samples,performance.now()-start),'unsettled');
    log({stage:'stationary',ticks:samples.length,pos:position().clone()});
  };
  try {
    const until=performance.now()+8000;
    while(!report().ready){
      check(performance.now()<until,'join-timeout');await wait(50,undefined,{signal});
    }
    log({stage:'ready',...report()});
    metrics?.start(bot.time.timeOfDay);
    await still(signal);
    const origin=position().clone();
    const inventory=bot.inventory.items();
    check(inventory.length<=1 && (!inventory.length || inventory[0].slot===36),'inventory-scope');
    const before=inventory[0]?.count??0;
    let rear;
    const verifyRear=paper===2?(x,y,z)=>{
      const b=bot.blockAt(new Vec3(x,y,z),false);
      if(!emptyBush(b))return false;
      if(!rear)log({stage:'rear',xyz:[x,y,z],name:b.name,type:b.type,state:b.stateId,bounds:b.boundingBox,shapes:b.shapes});
      rear??=[x,y,z];
      return rear.every((n,i)=>n===[x,y,z][i]);
    }:undefined;
    const selection=selectApproach(origin,terrain,inventory[0]?.name,verifyRear);
    if(!selection)log({stage:'no-neighbour',origin,ground:terrain(Math.floor(origin.x),origin.y-1,Math.floor(origin.z)),before});
    check(selection,'no-neighbour');
    const {target,block,stand}=selection;
    const route={origin:selection.origin,stand};
    const center=new Vec3(...stand).offset(.5,0,.5);
    let turned=false,landed,walking=false,coastUntil=0;
    const point=new Vec3(...target);
    wire=capture(point,{before,block});
    for(const [name,p] of baseline)wire.receive(name,p);
    check(wire.ready && bot.registry.blocksByName.red_sand.defaultState===123 && bot.registry.itemsByName.red_sand.id===62,'missing-baseline');
    log({stage:'selection',origin,route,target,block,entity:wire.player,before,mode:bot.game.gameMode,time:bot.time.timeOfDay,
      difficulty:report().difficulty,advancing:bot.time.doDaylightCycle});
    const audit=after=>{
      signal.throwIfAborted();
      const day=bot.time.clocks[bot.game.dimension];
      check(wire.ready && bot._client.username===settings.username && bot.entity.id===wire.player && bot.version==='26.1'
        && bot.protocolVersion===775 && bot.game.dimension==='overworld' && bot.game.gameMode==='survival' && !bot.currentWindow
        && bot.health===20 && report().ready && bot.time.doDaylightCycle===true
        && Number.isFinite(day?.rate) && day.rate>0 && Number.isSafeInteger(day.totalTicks) && day.totalTicks>=0 && day.totalTicks%24000<12500
        && Number.isInteger(bot.time.timeOfDay) && bot.time.timeOfDay>=0 && bot.time.timeOfDay<12500
        && bot.entity.onGround && corridorPose(position(),route) && (walking || (landed?position().distanceTo(center)<=.2:position().distanceTo(origin)<.025))
        && (clear() || walking && !bot.targetDigBlock && ['back','left','right','sprint','sneak','jump'].every(k=>!bot.getControlState(k))),'changed-session');
      check(!Object.values(bot.entities).some(e=>e.id!==bot.entity.id && e.position.distanceTo(position())<8),'interference');
      if(rear)check(verifyRear(...rear),'rear-changed');
      const now=bot.inventory.items();
      const count=before+Number(after);
      check(count ? now.length===1 && now[0].name===block && now[0].slot===36 && now[0].count===count : !now.length,'wrong-inventory');
      if(after)check(terrain(...target)==='air' && stopped && wire.summary().complete,'no-confirmation');
      else {
        const current=selectApproach(origin,terrain,now[0]?.name,verifyRear);
        check(current?.block===block && point.equals(new Vec3(...current.target)) && current.stand.every((n,i)=>n===stand[i])
          && bot.canDigBlock(bot.blockAt(point)),'target-changed');
      }
    };
    async function move(plan,dispatch,valid){
      metrics?.phase('motion');
      const intent=plan.intent;
      check(!issued && !landed && !walking && allowedMotion(intent,route),'wrong-edge');
      if(intent.kind==='turn'){
        check(!turned && reserve('turn')===true,'turn-spent');
        turned=true;dispatch();valid();
        await bot.lookAt(new Vec3(position().x+5*(stand[0]-route.origin[0]),position().y+1.62,
          position().z+5*(stand[2]-route.origin[2])),true);
        await wait(90,undefined,{signal});valid();return;
      }
      check(reserve('walk')===true,'walk-spent');
      const dx=stand[0]-route.origin[0],dz=stand[2]-route.origin[2];
      const remaining=()=>(center.x-position().x)*dx+(center.z-position().z)*dz;
      const forward=()=>-Math.sin(bot.entity.yaw)*dx-Math.cos(bot.entity.yaw)*dz;
      check(forward()>.997,'wrong-heading');
      const samples=[];
      dispatch();valid();walking=true;
      try{
        await new Promise((resolve,reject)=>{
          const finish=error=>{
            release();bot.off('physicsTick',tick);clearTimeout(timer);signal.removeEventListener('abort',abort);
            if(error)reject(error);else resolve();
          };
          const abort=()=>finish(Error('motion-aborted'));
          // Physics is emitted by a timer created before the authority
          // scope; bind only this short-lived listener to the active run.
          const tick=AsyncLocalStorage.bind(()=>{
            try{
              valid();
              check(bot.getControlState('forward') && forward()>.997 && samples.length<6,'hold-limit');
              samples.push({pos:position().clone(),remaining:remaining(),ground:bot.entity.onGround});
              if(remaining()<=.33)finish();
              else if(samples.length===6)abort();
            }catch(error){finish(error);}
          });
          const timer=setTimeout(abort,380);
          signal.addEventListener('abort',abort,{once:true});bot.on('physicsTick',tick);
          try{bot.setControlState('forward',true);}catch(error){finish(error);}
        });
        check(clear() && remaining()<=.33,'bad-release');
        coastUntil=performance.now()+105;
      }finally{
        release();walking=false;log({stage:'released',samples,clear:clear(),pos:position().clone()});
      }
    }
    const wireComplete=()=>!signal.aborted && issued && stopped && clear() && wire.summary().complete;
    async function execute(stop,recheck){
      metrics?.phase('dig');
      stop.throwIfAborted();
      check(landed && !walking && clear() && position().distanceTo(center)<=.2 && !issued && reserve('dig')===true,'attempt-spent');
      // Mining aim only after the durable barrier; no second attempt.
      recheck();
      await bot.lookAt(point.offset(.5,.5,.5),true);
      await wait(100,undefined,{signal:stop});
      recheck();
      const hit=bot.blockAtCursor(4);
      check(hit?.position.equals(point) && hit.name===block && bot.canDigBlock(hit),'wrong-ray');
      wire.begin(bot.entity.id);
      log({stage:'dig-intent',target});
      recheck();
      issued=true;
      await bot.dig(hit,'ignore');
      while(!wire.summary().complete)await wait(20,undefined,{signal:stop});
      await still(stop);
      stopped=true;
      audit(true);
    }
    let last=0;
    await gather({target,block,entity:wire.player,before,signal,wireComplete,execute,audit,release,log,route,move,database,
      query:async req=>{
        signal.throwIfAborted();
        if(coastUntil && !landed){
          if(performance.now()<coastUntil)await wait(coastUntil-performance.now(),undefined,{signal});
          check(clear() && center.distanceTo(position())<=.2,'bad-coast');
          landed=position().clone();
        }
        if(performance.now()-last<65)await wait(65-(performance.now()-last),undefined,{signal});
        const sent=performance.now();
        const reply=await query(req,signal);
        metrics?.frame(sent,reply);
        last=performance.now();
        log({stage:'witness',...reply});return reply;
      }});
    audit(true);
    clearTimeout(actionLimit);
    if(metrics){
      const safety=()=>{try{audit(true);}catch{cancel();}};
      bot.on('physicsTick',safety);
      try{await metrics.observe(query,signal,()=>audit(true));}
      finally{bot.off('physicsTick',safety);}
    }
  } finally {
    metrics?.close();clearTimeout(actionLimit);
    const gates=report();
    release();closing=true;
    if(!ended)bot.end('lab-stop');
    for(let i=0;i<100 && !ended;i++)await wait(20);
    if(!ended)bot._client.socket?.destroy();
    process.off('SIGTERM',cancel);process.off('SIGINT',cancel);
    log({stage:'closed',issued,ended,stopped,evidence:wire?.summary(),aborted:signal.aborted,gates});
    check(ended && !signal.aborted,'uncertain-close');
  }
}
