// Isolated 26.1 forest expedition. Server inventory and block observations
// settle effects; local predictions are used only for aiming and vetoes.
import {randomUUID,randomBytes,createPublicKey,verify} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {inspect,settings} from '../candidate.mjs';
import {reserveJoin,joinReadiness} from '../face.mjs';
import {requireThat as check} from './wood.mjs';
import {summary,transact,intact} from './tool-menu.mjs';
import {below,solid,free,stair,moveDecision} from './stair.mjs';
const key=createPublicKey({type:'spki',format:'der',key:Buffer.from('MCowBQYDK2VwAyEAyBmHrslrhak4qWxiRDSmmUhBXhAWbm4yV1wPXF8Cvb4=','base64')});
export function certify(req,w,start,end,entity){
  check(typeof w?.payload==='string'&&w.payload.length<12000&&verify(null,Buffer.from(w.payload),key,Buffer.from(w.signature,'base64')),'bad-signature');
  const r=JSON.parse(w.payload);
  check(r.taskId===req.taskId&&r.phase===req.phase&&r.nonce===req.nonce&&equal(r.blocks,req.blocks)&&r.matches.length===r.blocks.length
    &&r.player==='FecProbe26'&&r.world==='lab-survival-261'&&r.dimension==='minecraft:overworld'&&r.entity===entity
    &&r.at>=start&&r.at<=end&&end-start<=500&&Number.isSafeInteger(r.tick)&&r.tick%24000<12500
    &&r.health===20&&r.ground===true&&r.pos.every(Number.isFinite)&&Math.hypot(r.motion[0],r.motion[2])<.06,'bad-observation');return r;
}
const xyz=v=>[v.x,v.y,v.z],home=[-3,97,11],trunk=[-3,97,12],bench=[-3,97,10];
const near=(a,b)=>a.every((v,k)=>v===b[k]);
const at=([x,y,z],name)=>({x,y,z,name});
const count=(a,name)=>a.filter(i=>i.item===name).reduce((n,i)=>n+i.count,0);
let opened=false;
export async function tools({root,port,log,reserve,query,permission}){
  check(!opened&&port===35578&&permission instanceof AbortSignal,'closed');opened=true;
  const {api,Vec3}=await inspect(root),taskId=randomUUID(),ctl=new AbortController();
  const signal=AbortSignal.any([permission,ctl.signal,AbortSignal.timeout(210000)]),cancel=()=>ctl.abort();
  const pause=ms=>wait(ms,undefined,{signal});log({stage:'task',taskId});reserveJoin(signal,reserve);
  const bot=api.createBot({...settings,host:'127.0.0.1',port}),ready=joinReadiness();
  let entity,identified=false,spawned=false,positioned=false,window=false,ended=false,closing=false,active=false,walking=false,scope,done=false;
  const pos=()=>bot.entity.position,foot=()=>xyz(pos().floored()),v=p=>new Vec3(...p),center=p=>v(p).offset(.5,0,.5);
  const block=p=>bot.blockAt(v(p),false),get=p=>block(p)?.name,inv=()=>summary(bot.currentWindow??bot.inventory);
  const report=()=>ready.report({identified,spawned,positioned,grounded:bot.entity?.onGround===true,inventory:window,clock:Number.isInteger(bot.time?.timeOfDay)},bot.game?.difficulty);
  const release=()=>{bot.clearControlStates?.();bot.jumpQueued=false;};
  process.on('SIGINT',cancel);process.on('SIGTERM',cancel);signal.addEventListener('abort',release,{once:true});
  for(const ev of ['error','death','respawn','kicked'])bot.on(ev,cancel);
  bot.on('end',()=>{ended=true;if(!closing)cancel();});bot.on('spawn',()=>{if(spawned)cancel();spawned=true;});
  bot.on('forcedMove',()=>{if(positioned)cancel();positioned=true;});
  const items=new Set();
  bot._client.on('packet',(p,{state,name})=>{
    if(closing||signal.aborted)return;
    try{
      ready.receive(state,name,p);check(!ready.invalid,'difficulty');
      if(state==='login'&&name==='success'){check(!identified&&p.username===settings.username,'identity');identified=true;}
      check(!['add_resource_pack','resource_pack_send','transfer','respawn','start_configuration'].includes(name),'session-change');
      if(state!=='play')return;
      if(name==='login'){check(!entity&&p.worldState.name==='minecraft:overworld'&&p.worldState.gamemode==='survival'&&!p.isHardcore,'identity');entity=p.entityId;log({stage:'actor',entity});}
      if(name==='update_health')check(p.health===20,'damage');
      if(name==='open_window')check(scope?.kind==='open','unexpected-window');
      if(name==='window_items'){
        check(p.carriedItem.itemCount===0,'occupied-cursor');if(!window){check(p.windowId===0&&p.items.length===46,'wrong-login-menu');window=true;}
        log({stage:'window',id:p.windowId,state:p.stateId,slots:p.items.map(i=>i.itemCount?[i.itemId,i.itemCount]:null)});
      }
      if(name==='set_slot'||name==='set_player_inventory'){
        const s=p.item??p.contents;log({stage:'slot',id:p.windowId,state:p.stateId,k:p.slot??p.slotId,item:s.itemId,n:s.itemCount});
      }
      if(name==='spawn_entity'&&p.type===71&&positioned&&Math.hypot(p.x-pos().x,p.y-pos().y,p.z-pos().z)<8){
        items.add(p.entityId);log({stage:'drop',id:p.entityId,pos:[p.x,p.y,p.z]});
      }
      if(name==='entity_metadata'&&items.has(p.entityId))for(const m of p.metadata)if(m.key===8&&m.type==='item_stack')log({stage:'drop-stack',id:p.entityId,item:m.value.itemId,n:m.value.itemCount});
      if(name==='collect'&&p.collectorEntityId===entity)log({stage:'collect',actor:entity,id:p.collectedEntityId,n:p.pickupItemCount});
      if(name==='block_change'&&positioned&&v(xyz(p.location)).distanceTo(pos())<6)log({stage:'block',p:xyz(p.location),state:p.type});
    }catch(e){log({stage:'protocol-stop',reason:e.message});cancel();}
  });
  const safe=()=>{
    signal.throwIfAborted();const e=bot.entity,day=bot.time.clocks?.overworld;
    check(bot.version==='26.1'&&bot.protocolVersion===775&&bot.game.dimension==='overworld'&&bot.game.gameMode==='survival'&&e.id===entity
      &&bot.health===20&&bot.time.doDaylightCycle&&day?.rate>0&&day.totalTicks%24000<12500&&e.position.distanceTo(center(home))<8
      &&!e.isInWater&&!e.isInLava&&e.position.y>=93.95&&(walking||report().ready),'unsafe-session');
    check(!Object.values(bot.entities).some(t=>t.id!==entity&&t.name!=='item'&&t.position.distanceTo(pos())<5),'interference');
  };
  bot.on('physicsTick',()=>{if(active&&!closing&&!signal.aborted)try{safe();}catch(e){log({stage:'safety',reason:e.message,pos:xyz(pos())});cancel();}});
  const raw=bot._client.write;
  bot._client.write=function(name,p){
    if(['use_item','use_entity','block_place','block_dig','window_click','close_window'].includes(name)){
      try{
        safe();const s=scope;check(s,'no-effect-scope');
        if(name==='window_click')check(s.kind==='menu'&&++s.sent<=12,'unexpected-click');
        else if(name==='close_window')check(s.kind==='close'&&s.id===p.windowId&&++s.sent===1,'unexpected-close');
        else if(name==='block_place')check(['open','place'].includes(s.kind)&&p.hand===0&&near(s.where,xyz(p.location))&&++s.sent===1,'unexpected-use');
        else if(name==='block_dig'){
          check(s.kind==='dig'&&near(s.where,xyz(p.location))&&((s.sent===0&&p.status===0)||(s.sent===1&&[1,2].includes(p.status))),'unexpected-dig');
          p={...p,face:s.face};s.sent++;
        }else throw Error('not-authorized');
        if(name!=='window_click')log({stage:'out',name,status:p.status,where:s.where,direction:p.direction??p.face,id:p.windowId});
      }catch(e){log({stage:'write-stop',reason:e.message});cancel();return;}
    }
    return raw.call(this,name,p);
  };
  let effects=0,queries=0,last=-1;
  async function effect(kind,args,fn){
    safe();check(!scope&&++effects<=55&&reserve('effect'+effects),'budget');scope={kind,sent:0,...args};log({stage:'intent',n:effects,...scope});
    let timer;
    try{await Promise.race([fn(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('no-effect-response')),8500);})]);check(scope.sent>0,'no-dispatch');}
    finally{scope=undefined;clearTimeout(timer);}
  }
  async function observe(phase,blocks,test=()=>true){
    for(let attempt=0;attempt<4;attempt++){
      if(attempt)await pause(260);safe();check(++queries<=130,'query-budget');
      const req={taskId,phase,nonce:randomBytes(32).toString('hex'),blocks};const start=Date.now();
      const reply=await query(req,signal),end=Date.now();log({stage:'witness',start,end,...reply});
      const r=certify(req,reply,start,end,entity);safe();
      if(r.tick>last&&r.matches.every(x=>x===true)&&pos().distanceTo(v(r.pos))<.08&&equal(inv(),r.inventory)&&test(r.inventory)){
        last=r.tick;return r;
      }
      log({stage:'observe-again',phase,attempt,local:inv(),tick:r.tick});
    }
    throw Error('unsettled-'+phase);
  }
  async function select(name){
    const hot=inv().filter(s=>s.slot<9);const slot=name?hot.find(s=>s.item===name)?.slot:[0,1,2,3,4,5,6,7,8].find(k=>!hot.some(s=>s.slot===k));
    check(slot!=null,'no-held-slot');safe();if(slot!==bot.quickBarSlot){bot.setQuickBarSlot(slot);await pause(150);}
    check(name?bot.heldItem?.name===name:!bot.heldItem,'wrong-held-item');
  }
  async function aim(p,dy=.5){
    safe();await bot.lookAt(center(p).offset(0,dy,0),true);await pause(130);safe();
    const hit=bot.blockAtCursor(4.45);check(hit&&near(xyz(hit.position),p),'occluded');return hit;
  }
  async function dig(p){
    const name=get(p);check(!near(p,below(foot()))&&(name==='oak_log'||solid(name))&&intact(bot.inventory)&&!bot.currentWindow,'unsafe-dig');
    await select(name==='stone'?'wooden_pickaxe':null);
    const before=inv(),hit=await aim(p);check(hit.name===name&&bot.canDigBlock(hit)&&bot.digTime(hit)<5000,'unmineable');
    await observe('beforeDig',[at(p,name),at(below(foot()),get(below(foot())))]);
    await effect('dig',{where:p,face:hit.face,name},()=>bot.dig(hit,'ignore'));await pause(320);
    const old=before.find(i=>i.item==='wooden_pickaxe');
    await observe('mined',[at(p,'air')],a=>name!=='stone'||a.some(i=>i.item==='wooden_pickaxe'&&i.damage===old.damage+1));
    check(get(p)==='air','not-air');
  }
  async function move(to){
    const from=foot(),dx=to[0]-from[0],dz=to[2]-from[2],rise=to[1]-from[1];
    check(Math.abs(dx)+Math.abs(dz)===1&&Math.abs(rise)<=1&&solid(get(below(to)))&&[0,1,2].every(i=>free(get(below(to,-i))))
      &&(rise<1||free(get(below(from,-3)))),'unsafe-step');
    await observe('step',[at(below(to),get(below(to))),at(below(from),get(below(from)))]);
    await bot.lookAt(pos().offset(dx,1.62,dz),true);await pause(125);safe();
    walking=true;const ticks=[];
    try{
      let coasting=false;
      if(rise===1)bot.setControlState('jump',true);else bot.setControlState('forward',true);
      await new Promise((resolve,reject)=>{
        const finish=e=>{clearTimeout(timer);bot.off('physicsTick',tick);release();e?reject(e):resolve();};
        const tick=()=>{try{
          safe();const e=bot.entity,p=e.position.minus(center(from)),d=p.x*dx+p.z*dz,advance=e.velocity.x*dx+e.velocity.z*dz;
          const s={distance:d,advance,h:p.y,side:p.x*dz-p.z*dx,rise,ground:e.onGround,ticks:ticks.length+1};ticks.push(s);
          const decision=moveDecision(s);if(decision==='settled')return finish();
          if(rise===1&&ticks.length===1){check(!e.onGround,'missed-jump');bot.setControlState('jump',false);bot.setControlState('forward',true);}
          if(decision==='coast'&&!coasting){coasting=true;bot.setControlState('forward',false);}
        }catch(e){finish(e);}};
        const timer=setTimeout(()=>finish(Error('walk-timeout')),2200);bot.on('physicsTick',tick);
      });
    }finally{release();walking=false;log({stage:'step',from,to,ticks});}
    await pause(260);safe();check(near(foot(),to),'wrong-cell');await observe('landed',[at(below(to),get(below(to)))]);
  }
  async function recipe(kind,test){
    const w=bot.currentWindow??bot.inventory;
    await effect('menu',{recipe:kind},()=>transact({bot,kind,signal,log,safe,permit:()=>check(intact(w),'dirty')}));
    await observe(kind,[at(below(foot()),get(below(foot())))],test);
  }
  async function pick(kind){
    await select(null);const hit=await aim(bench);check(hit.name==='crafting_table','missing-table');
    await observe('bench',[at(bench,'crafting_table')]);
    await effect('open',{where:bench},async()=>{
      const face=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]][hit.face];
      check(face&&hit.intersect,'missing-hit');
      await bot.activateBlock(hit,v(face),hit.intersect.minus(hit.position));while(!bot.currentWindow||!bot.currentWindow.slots.some(Boolean))await pause(35);
    });
    await pause(200);check(bot.currentWindow?.type==='minecraft:crafting'&&intact(bot.currentWindow),'menu-not-open');
    await observe('openBench',[at(bench,'crafting_table')]);
    await recipe(kind,a=>count(a,kind==='wood'?'wooden_pickaxe':'stone_pickaxe')===1);
    const w=bot.currentWindow;await effect('close',{id:w.id},()=>bot.closeWindow(w));await pause(300);
    await observe('closedBench',[at(bench,'crafting_table')]);
  }
  try{
    const until=performance.now()+12000;
    while(!report().ready){check(performance.now()<until,'join-timeout');await pause(50);}
    await pause(900);active=true;safe();check(near(foot(),home)&&intact(bot.inventory),'unexpected-start');
    const logs=[below(trunk,-1),below(trunk,-2)];
    await observe('start',[...logs.map(p=>at(p,'oak_log')),at(bench,'air'),at(below(bench),'grass_block')],a=>equal(a,[{slot:9,item:'crafting_table',count:1}]));
    for(const p of logs)await dig(p);
    if(count(inv(),'oak_log')<2){await move(trunk);await pause(450);await move(home);}
    await observe('timber',logs.map(p=>at(p,'air')),a=>count(a,'oak_log')===2);
    await recipe('boards',a=>count(a,'oak_planks')===4);await recipe('boards',a=>count(a,'oak_planks')===8);
    await recipe('sticks',a=>count(a,'stick')===4&&count(a,'oak_planks')===6);
    await recipe('equipTable',a=>a.some(i=>i.slot<9&&i.item==='crafting_table'));
    await select('crafting_table');const base=below(bench),ref=await aim(base,.999);check(ref.face===1&&get(bench)==='air','unsafe-placement');
    await observe('beforePlace',[at(base,'grass_block'),at(bench,'air')]);
    await effect('place',{where:base},()=>bot.placeBlock(ref,new Vec3(0,1,0)));await pause(250);
    await observe('placed',[at(bench,'crafting_table')],a=>!count(a,'crafting_table'));
    await pick('wood');const route=stair(home,get);log({stage:'route',route});check(route.length===3,'no-return-route');
    for(const step of route){
      for(const p of step.digs){check(!['gravel','sand','lava','water'].includes(get(below(p,-1))),'unstable-roof');await dig(p);}
      await move(step.foot);
    }
    const end=foot(),dx=(end[0]-home[0])/3,dz=(end[2]-home[2])/3;
    for(const h of [1,0])if(count(inv(),'cobblestone')<3){const p=[end[0]+dx,end[1]+h,end[2]+dz];check(get(p)==='stone','no-safe-rock');await dig(p);}
    await observe('stoneCollected',[at(below(end),'stone')],a=>count(a,'cobblestone')>=3);
    for(const target of [route[1].foot,route[0].foot,home])await move(target);
    await pick('stone');await pause(550);await observe('complete',[at(bench,'crafting_table')],a=>count(a,'stone_pickaxe')===1&&count(a,'wooden_pickaxe')===1);
    done=true;
  }catch(e){log({stage:'stopped',reason:String(e.message).slice(0,90),pos:positioned?xyz(pos()):null,inventory:window?inv():[]});throw e;}
  finally{
    active=false;closing=true;release();if(!ended)bot.end('lab-stop');for(let i=0;i<25&&!ended;i++)await wait(50);
    process.off('SIGINT',cancel);process.off('SIGTERM',cancel);log({stage:'closed',ended,done,queries,effects});check(ended,'uncertain-exit');
  }
}
