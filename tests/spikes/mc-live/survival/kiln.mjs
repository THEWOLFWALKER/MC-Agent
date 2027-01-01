import {requireThat as check} from './wood.mjs';
import {normalize} from './tool-menu.mjs';
export const rock=n=>['stone','andesite','diorite','granite','iron_ore','coal_ore','tuff','deepslate'].includes(n);
export const floor=n=>rock(n)||['grass_block','dirt'].includes(n);
export const unstable=n=>!n||['gravel','sand','water','lava'].includes(n);
export function exposed([x,y,z],get,coal){
  const result=[];
  for(const [dx,dz] of [[-1,0],[1,0],[0,1],[0,-1]])for(const dy of [1,0]){
    const p=[x+dx,y+dy,z+dz],n=get(p);
    if((n==='iron_ore'||coal&&n==='coal_ore')&&floor(get([p[0],y-1,p[2]]))&&!unstable(get([p[0],p[1]+1,p[2]])))result.push(p);
  }
  return result.sort((a,b)=>Number(get(a)==='coal_ore')-Number(get(b)==='coal_ore'));
}
export function transfer(w,id,k,n){
  check(w.type==='minecraft:furnace'&&w.inventoryStart===3&&w.id>0&&!w.selectedItem&&Number.isInteger(n)&&n>=1&&n<=8,'kiln-state');
  const steps=[],add=(slot,button,after,cursor)=>steps.push({slot,button,after,cursor});
  if(k===2){
    const dst=w.slots.findIndex((s,i)=>i>=3&&!s);
    check([898,905].includes(id)&&w.slots[2]?.type===id&&w.slots[2].count===n&&dst>=3,'no-product');
    add(k,0,null,[id,n]);add(dst,0,[id,n],null);
  }else{
    const src=w.slots.findIndex((s,i)=>i>=3&&s?.type===id&&s.count>=n);
    check(src>=3&&!w.slots[k]&&(k===0&&[134,904].includes(id)||k===1&&[36,897,898].includes(id)),'bad-furnace-input');
    let left=w.slots[src].count;add(src,0,null,[id,left]);
    if(left===n)add(k,0,[id,n],null);
    else{
      for(let i=1;i<=n;i++){left--;add(k,1,[id,i],[id,left]);}
      add(src,0,[id,left],null);
    }
  }
  return steps;
}
// No speculative progress. The caller verifies slots, progress and inventory
// at the server, independently of these ordinary player clicks.
export async function load({bot,id,k,n,log,safe}){
  const w=bot.currentWindow,steps=transfer(w,id,k,n),write=bot._client.write;
  let i=0,armed=false;
  bot._client.write=function(name,p){
    if(name!=='window_click')return write.call(this,name,p);
    safe();check(armed&&bot.currentWindow===w&&i<steps.length,'unplanned-kiln-click');armed=false;
    const data=normalize(p,steps[i++],w.id);log({stage:'click',kind:'kiln',packet:data});return write.call(this,name,data);
  };
  try{
    for(const step of steps){safe();check(bot.currentWindow===w,'kiln-closed');armed=true;await bot.clickWindow(step.slot,step.button,0);check(!armed,'no-click');}
    check(!w.selectedItem&&i===steps.length,'kiln-cursor');
  }finally{bot._client.write=write;}
}
