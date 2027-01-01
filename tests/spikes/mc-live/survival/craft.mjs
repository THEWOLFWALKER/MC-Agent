import {setTimeout as wait} from 'node:timers/promises';
import {requireThat as check,clickGuard,recipe,order} from './wood.mjs';
import {previewGate} from './recovery.mjs';

// No production `craft` skill exists. Reserve one composite input, not one
// retryable operation per click. Once spent, failure remains ambiguous.
export async function craftOnce({bot,signal,phase,wood,reserve,observe,log,safe,fresh,active=()=>{},recovered=false,held=false,baseState}){
  const planks=phase==='postPlanks';
  if(held)check(!recovered&&phase==='postTable'&&wood==='oak'&&Number.isSafeInteger(baseState)&&baseState>=0,'wrong-source');
  const from=planks?'postMine':held?'preTable':recovered?'recovery':'postPlanks';
  const out=planks?wood+'_planks':'crafting_table',count=planks?4:1;
  const item=bot.registry.itemsByName[out].id;
  const clean=()=>bot.inventory.id===0&&!bot.currentWindow&&!bot.inventory.selectedItem&&bot.inventory.slots.slice(0,9).every(i=>!i);
  const r=recipe(bot.recipesFor(item,null,count),wood,phase);
  const steps=order(phase,recovered||held),guard=clickGuard(wood,phase,recovered||held),grid=planks?null:previewGate(wood);
  const prior=await observe(from);safe(from);
  check(clean()&&prior.inventory.length===1,'wrong-input');
  const write=bot._client.write;
  let clicks=0,result=false,removed=false,state=held?baseState:-1,spent=false,settled=false,failed=false;
  let wake;
  const deadline=performance.now()+6000;
  function valid(){
    signal.throwIfAborted();safe();
    check(spent&&!failed&&performance.now()<deadline&&!bot.currentWindow,'craft-revoked');
  }
  function receive(p,{name}){
    if(!spent)return;
    if(['set_slot','window_items','set_cursor_item','set_player_inventory'].includes(name)){
      log({stage:'craft-packet',phase,name,packet:p});
      if(name!=='set_slot'||p.windowId!==0||!Number.isInteger(p.stateId)||p.stateId<=state){failed=true;return;}
      state=p.stateId;
      if(grid){
        try{grid.receive(clicks,p.slot,p.item);}catch{failed=true;return;}
        if(clicks===5)result=true;
        if(clicks===6&&p.slot===0)removed=true;
      }else if(p.slot===0){
        if(p.item?.itemId===item&&p.item.itemCount===count&&clicks===steps.length-2)result=true;
        else if(p.item?.itemCount===0){if(result&&clicks>=steps.length-1)removed=true;}
        else failed=true;
      }else if(!(p.slot>=1&&p.slot<=4&&clicks>=steps.length-1&&p.item?.itemCount===0))failed=true;
    }
    if(['collect','close_window','open_window','respawn','transfer','start_configuration'].includes(name))failed=true;
  }
  function listener(p,meta){
    try{receive(p,meta);}finally{if(failed||grid?.authorized(clicks))wake?.();}
  }
  bot._client.on('packet',listener);
  async function verifiedGrid(){
    for(const [slot,button] of steps){
      valid();
      if(slot===9){await wait(100,undefined,{signal});valid();}
      if(!grid.authorized(clicks)){
        await new Promise(resolve=>{wake=resolve;});wake=undefined;valid();
      }
      check(grid.authorized(clicks),'premature-grid');
      if(slot===0)check(bot.inventory.slots[0]?.type===item&&bot.inventory.slots[0].count===1,'wrong-result');
      if(slot===9)check(bot.inventory.slots.every(i=>!i)&&bot.inventory.selectedItem?.type===item&&bot.inventory.selectedItem.count===1,'unconsumed-grid');
      // Wait for the actual server result, not craft()'s local result injection.
      await bot.clickWindow(slot,button,0);
    }
  }
  let timer;
  try{
    check(reserve(phase)===true,'craft-spent');spent=true;active(true);
    log({stage:'craft-barrier',phase,tick:prior.tick,status:'may-have-dispatched',recipe:r});
    bot._client.write=function(name,p){
      if(name!=='window_click')return write.call(this,name,p);
      valid();check((!grid||grid.authorized(clicks))&&(clicks!==0||Date.now()-prior.at<=500)&&(![0,9].includes(p.slot)||!clicks||result)
        &&(p.slot!==9||!clicks||removed)&&(state<0||p.stateId===state),'missing-result');
      const packet=guard(p);clicks++;log({stage:'craft-click',phase,packet});
      valid();if(clicks===1)fresh();return write.call(this,name,packet);
    };
    await Promise.race([held?verifiedGrid():bot.craft(r,1),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('craft-timeout')),6000);})]);
    await wait(350,undefined,{signal});valid();
    check(clean()&&clicks===steps.length&&result&&removed,'incomplete-craft');safe(phase);
    const a=await observe(phase);await wait(260,undefined,{signal});const b=await observe(phase);
    valid();safe(phase);check(clean()&&b.tick-a.tick>=4,'unstable-craft');
    settled=true;log({stage:'craft-settled',phase,ticks:[a.tick,b.tick],inventory:b.inventory,status:'confirmed'});
  }finally{
    clearTimeout(timer);active(false);bot._client.off('packet',listener);
    // A timed-out plugin promise must never resume clicking after teardown.
    if(settled)bot._client.write=write;
    else {failed=true;wake?.();if(spent)log({stage:'craft-unresolved',phase,clicks,status:'ambiguous'});}
  }
}
