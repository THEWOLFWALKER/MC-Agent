import {setTimeout as wait} from 'node:timers/promises';
import {requireThat as check} from './wood.mjs';

// Each plan makes a single result using ordinary left/right clicks, never
// shift-click, drag, number-swap, recipe-book autofill or local result injection.
const recipes={boards:[[[134,[1]]],[36,4]],sticks:[[[36,[1,3]]],[947,4]],
  furnace:[[[35,[1,2,3,4,6,7,8,9]]],[335,1]],iron:[[[905,[1,2,3]],[947,[5,8]]],[934,1]],
  coalTorch:[[[897,[1]],[947,[3]]],[323,4]],charTorch:[[[898,[1]],[947,[3]]],[323,4]],
  wood:[[[36,[1,2,3]],[947,[5,8]]],[914,1]],stone:[[[35,[1,2,3]],[947,[5,8]]],[924,1]]};
const same=(v,a)=>a?v?.type===a[0]&&v.count===a[1]:!v;
const pair=(id,n)=>n?[id,n]:null;
export function intact(w){return !w.selectedItem&&w.slots.slice(0,w.inventoryStart).every(s=>!s);}
export function summary(w){
  const a=[];
  for(let k=w.inventoryStart;k<w.inventoryEnd;k++){
    const v=w.slots[k];if(!v)continue;
    const s=k-w.inventoryStart+9;
    const row={slot:s>=36?s-36:s,item:v.name,count:v.count};
    if([914,924,934].includes(v.type))row.damage=v.durabilityUsed??0;
    a.push(row);
  }
  return a.sort((a,b)=>a.slot-b.slot);
}
export function planMenu(w,kind){
  const table=['wood','stone','furnace','iron'].includes(kind),hotOutput=table||kind==='charTorch'||kind==='coalTorch';
  check(intact(w)&&w.type===(table?'minecraft:crafting':'minecraft:inventory')&&w.inventoryStart===(table?10:9),'wrong-menu');
  const hot=w.inventoryStart+27,slots=w.slots.map(v=>v?[v.type,v.count]:null),steps=[];
  const pick=f=>slots.findIndex((s,k)=>k>=w.inventoryStart&&k<w.inventoryEnd&&f(s,k));
  const add=(slot,button,after,cursor)=>{slots[slot]=after;steps.push({slot,button,after,cursor});};
  if(kind==='equipTable'){
    const src=pick(s=>s?.[0]===333&&s[1]===1),target=pick((s,k)=>!s&&k>=hot);
    check(src>=w.inventoryStart&&src<hot&&target>=hot,'no-bench');add(src,0,null,[333,1]);add(target,0,[333,1],null);
    return {steps,cells:[],result:null};
  }
  check(Object.hasOwn(recipes,kind),'unknown-recipe');const [parts,result]=recipes[kind];
  for(const [type,cells] of parts){
    const src=pick(s=>s?.[0]===type&&s[1]>=cells.length);check(src>=w.inventoryStart,'missing-material');
    let n=slots[src][1];add(src,0,null,[type,n]);
    for(const k of cells)add(k,1,[type,1],pair(type,--n));
    if(n)add(src,0,[type,n],null);
  }
  add(0,0,null,result);
  let target=table?-1:pick(s=>s?.[0]===result[0]&&s[1]+result[1]<=64);
  if(target<0)target=pick((s,k)=>!s&&(!hotOutput||k>=hot));check(target>=w.inventoryStart,'no-result-space');
  add(target,0,[result[0],(slots[target]?.[1]??0)+result[1]],null);
  return {steps,cells:parts.flatMap(p=>p[1]),result};
}
export function normalize(p,step,id){
  check(p.windowId===id&&p.slot===step.slot&&p.mouseButton===step.button&&p.mode===0&&Number.isSafeInteger(p.stateId)&&p.stateId>=0
    &&p.changedSlots?.length===1&&p.changedSlots[0].location===p.slot,'wrong-click');
  function item(v,a){
    check(v?.itemCount===(a?.[1]??0)&&v.components?.length===0&&v.removeComponents?.length===0&&(a?v.itemId===a[0]:v.itemId==null),'unexpected-stack');
    return a?{itemId:v.itemId,itemCount:v.itemCount,components:[],removeComponents:[]}:null;
  }
  return {...p,cursorItem:item(p.cursorItem,step.cursor),changedSlots:[{location:p.slot,item:item(p.changedSlots[0].item,step.after)}]};
}
export async function transact({bot,kind,signal,log,safe,permit}){
  const w=bot.currentWindow??bot.inventory,plan=planMenu(w,kind),{steps,cells,result}=plan;
  let n=0,failed=false,taking=false,revision=-1,previews=0,final=false;const cleared=new Set();
  const valid=()=>{signal.throwIfAborted();safe();check(!failed&&(bot.currentWindow??bot.inventory)===w,'lost-menu');};
  function packet(p,{name}){
    if(['window_items','open_window','close_window','set_cursor_item','set_player_inventory','collect'].includes(name)){failed=true;return;}
    if(name!=='set_slot')return;
    if(p.windowId!==w.id||!Number.isSafeInteger(p.stateId)||p.stateId<=revision){failed=true;return;}
    revision=p.stateId;
    if(p.slot===0){
      previews++;final=result&&p.item.itemId===result[0]&&p.item.itemCount===result[1];
      if(!taking&&n&&steps[n-1]?.slot===cells.at(-1)&&!final)failed=true;
    }else if(taking&&cells.includes(p.slot)&&!p.item.itemCount&&!cleared.has(p.slot))cleared.add(p.slot);
    else failed=true;
  }
  const write=bot._client.write;let armed=false;
  bot._client.on('packet',packet);
  bot._client.write=function(name,p){
    if(name!=='window_click')return write.call(this,name,p);
    valid();check(armed&&n<steps.length&&(revision<0||revision===p.stateId),'unplanned-click');armed=false;
    const data=normalize(p,steps[n++],w.id);log({stage:'click',kind,packet:data});return write.call(this,name,data);
  };
  try{
    valid();permit();log({stage:'menu-start',kind,id:w.id,steps:steps.length});
    for(const step of steps){
      valid();const {slot,button}=step;
      if(slot===0){check(previews>=cells.length&&final&&same(w.slots[0],result)&&!w.selectedItem,'missing-preview');taking=true;}
      const old=previews;armed=true;await bot.clickWindow(slot,button,0);valid();check(!armed,'unsent');
      if(slot===0){
        const until=performance.now()+2000;
        while(cleared.size!==cells.length||!w.slots.slice(0,w.inventoryStart).every(s=>!s)){
          valid();check(performance.now()<until,'missing-consumption');await wait(20,undefined,{signal});
        }
        check(previews>old&&same(w.selectedItem,result),'incorrect-result');
      }else if(slot<w.inventoryStart)check(previews>old,'no-response');
      check(same(w.selectedItem,step.cursor)&&same(w.slots[slot],step.after),'prediction-drift');
    }
    await wait(130,undefined,{signal});valid();check(n===steps.length&&intact(w),'menu-not-clean');
    log({stage:'menu-end',kind,id:w.id,cleared:[...cleared],inventory:summary(w)});
  }finally{failed=true;bot._client.off('packet',packet);bot._client.write=write;}
}
