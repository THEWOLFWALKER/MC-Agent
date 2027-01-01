// Standalone recovery, never attaches the prior gather code or spent grid.
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual as equal} from 'node:util';
import {inspect,settings} from '../candidate.mjs';
import {reserveJoin,joinReadiness} from '../face.mjs';
import {craftOnce} from './craft.mjs';
import {requireThat as check} from './wood.mjs';
import {anchor,near,reclaim,recoveryProofs} from './recovery.mjs';
let opened=false;
export function catalog(registry){
  for(const [id,name] of [[36,'oak_planks'],[752,'oak_button'],[768,'oak_pressure_plate'],[333,'crafting_table']])check(registry.items[id].name===name,'wrong-ids');
  const list=Object.values(registry.recipes).flat().filter(r=>{
    const cells=(r.inShape||r.ingredients||[]).flat();return cells.includes(36)&&cells.every(x=>x===36||x===null)
      &&(!r.inShape||r.inShape.length<=2&&r.inShape.every(row=>row.length<=2));
  });
  check(equal(list.map(r=>[r.inShape??r.ingredients,r.result.id,r.result.count]).sort((a,b)=>a[1]-b[1]),[
    [[[36,36],[36,36]],333,1],[[36],752,1],[[[36,36]],768,1],[[[36],[36]],947,4]
  ]),'catalog-drift');
}
export async function recoverTable({root,port,log,reserve,query,permission}){
  check(!opened&&port===35578&&typeof log==='function'&&typeof reserve==='function'&&typeof query==='function'
    &&permission instanceof AbortSignal&&!permission.aborted,'closed');opened=true;
  const {api,Vec3}=await inspect(root);
  const raw=readFileSync(new URL('single-initial.json',import.meta.url));
  check(createHash('sha256').update(raw).digest('hex')==='ba624db788dfd0ef4321efebb3df600d57ee47f3713d8d18bb805eb33d05848f','baseline');
  const {items}=JSON.parse(raw),taskId=randomUUID();log({stage:'new-task',taskId});
  const ctl=new AbortController(),signal=AbortSignal.any([permission,ctl.signal,AbortSignal.timeout(30000)]);
  const cancel=()=>ctl.abort();reserveJoin(signal,reserve);
  const bot=api.createBot({...settings,host:'127.0.0.1',port});
  let session,wire,identified=false,spawned=false,positioned=false,healthy=false,closing=false,ended=false,active=false,menu=false,finished=false;
  const ready=joinReadiness(),trace=[];
  const idle=()=>!bot.targetDigBlock&&!bot.jumpQueued&&!['forward','back','left','right','jump','sneak','sprint'].some(k=>bot.getControlState(k));
  const report=()=>ready.report({identified,spawned,positioned,grounded:bot.entity?.onGround===true,
    inventory:wire?.complete()===true,clock:Number.isInteger(bot.time?.timeOfDay)},bot.game?.difficulty);
  const original=bot._client.write;
  bot._client.write=function(name,p){
    if(['block_dig','block_place','use_item','use_entity','arm_animation','close_window'].includes(name)||name==='window_click'&&!menu){cancel();return;}
    if(name==='window_click')signal.throwIfAborted();return original.call(this,name,p);
  };
  for(const event of ['error','death','windowOpen','respawn','kicked'])bot.on(event,cancel);
  bot.on('end',()=>{ended=true;if(!closing)cancel();});
  bot.on('spawn',()=>{if(spawned)cancel();spawned=true;});bot.on('forcedMove',()=>{if(positioned)cancel();positioned=true;});
  process.on('SIGINT',cancel);process.on('SIGTERM',cancel);
  const position=()=>{const {x,y,z}=bot.entity.position;return [x,y,z];};
  function safe(phase){
    signal.throwIfAborted();const day=bot.time?.clocks?.overworld;
    check(report().ready&&bot.entity.id===session&&bot._client.username===settings.username&&bot.game.gameMode==='survival'
      &&bot.game.dimension==='overworld'&&bot.version==='26.1'&&bot.protocolVersion===775&&bot.health===20&&bot.time.doDaylightCycle===true
      &&Number.isSafeInteger(day?.totalTicks)&&day.totalTicks>=0&&day.totalTicks%24000<12500&&day.rate>0&&idle()&&near(position())
      &&position()[1]===97&&!bot.entity.isInWater&&!bot.entity.isInLava&&!bot.currentWindow&&bot.inventory.id===0,'session');
    check(!Object.values(bot.entities).some(e=>e.id!==session&&e.position.distanceTo(bot.entity.position)<8),'interference');
    const read=(x,y,z)=>bot.blockAt(new Vec3(x,y,z),false)?.name;
    check([96,97,98,99].every((y,i)=>read(-3,y,11)===['grass_block','air','air','air'][i]&&read(-3,y,12)===['dirt','air','oak_log','oak_log'][i]),'changed-area');
    if(phase){
      const [slot,id,count]=phase==='recovery'?[36,36,4]:[9,333,1],s=bot.inventory.slots[slot];
      check(!bot.inventory.selectedItem&&bot.inventory.slots.filter(Boolean).length===1&&s?.type===id&&s.count===count,'wrong-menu');
    }
  }
  bot.on('physicsTick',()=>{
    if(closing||!positioned)return;
    try{
      check(idle()&&near(position())&&trace.length<625&&(!healthy||bot.health===20),'unexpected-motion');
      trace.push({ground:bot.entity.onGround,health:bot.health,pos:position()});
      if(active)safe();
    }catch(e){if(!signal.aborted)log({stage:'guard',reason:e.message});cancel();}
  });
  bot._client.on('packet',(p,{state,name})=>{
    if(closing||signal.aborted)return;
    try{
      ready.receive(state,name,p);check(!ready.invalid,'difficulty');
      if(state==='login'&&name==='success'){check(!identified&&p.username===settings.username,'identity');identified=true;}
      check(!['add_resource_pack','resource_pack_send','transfer','respawn','open_window','start_configuration'].includes(name),'invalidated');
      if(state!=='play')return;
      if(name==='update_health'){check(p.health===20,'damage');healthy=true;}
      if(name==='login'){
        check(!wire&&p.worldState?.name==='minecraft:overworld'&&p.worldState.gamemode==='survival'&&p.isHardcore===false,'wrong-world');
        session=p.entityId;wire=reclaim({actor:session,items,anchor,log,single:true});log({stage:'identity',session});
      }
      if(menu){
        if(['collect','close_window','set_player_inventory','set_cursor_item','window_items'].includes(name))cancel();
      }else if(wire)wire.receive(name,p);
    }catch(e){log({stage:'guard',reason:e.message});cancel();}
  });
  try{
    const until=performance.now()+12000;
    while(!healthy||!report().ready){check(performance.now()<until,'missing-recovery');await wait(50,undefined,{signal});}
    catalog(bot.registry);active=true;safe('recovery');const index=trace.length;await wait(1100,undefined,{signal});
    check(trace.length-index>=20,'no-settle');safe('recovery');log({stage:'settled',ticks:trace.length-index,taskId});
    const validate=recoveryProofs(taskId,session);let requested=0;
    const observe=async phase=>{
      if(requested)await wait(275,undefined,{signal});safe(phase);
      const req={nonce:randomBytes(32).toString('hex'),phase,taskId};requested=performance.now();const start=Date.now();
      const reply=await query(req,signal),end=Date.now();log({stage:'witness',start,end,...reply});
      check(performance.now()-requested<=500,'expired');safe(phase);return validate(req,reply,start,end);
    };
    await observe('recovery');await observe('recovery');
    await craftOnce({bot,signal,phase:'postTable',wood:'oak',recovered:true,reserve,observe,log,safe,
      fresh(){signal.throwIfAborted();check(performance.now()-requested<=500,'expired-click');},active(value){menu=value;}});
    safe('postTable');finished=true;
  }finally{
    closing=true;if(!ended)bot.end('lab-stop');
    for(let i=0;i<20&&!ended;i++)await wait(50);
    log({stage:'closed',taskId,ended,finished,aborted:signal.aborted,trace});
    process.off('SIGINT',cancel);process.off('SIGTERM',cancel);check(ended,'unknown-end');
  }
}
