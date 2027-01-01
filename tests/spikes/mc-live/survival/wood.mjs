import {isDeepStrictEqual as equal} from 'node:util';

export function requireThat(ok,reason){if(!ok)throw Error(reason);}
const axes=[[1,0],[-1,0],[0,1],[0,-1]];
export const supports=['grass_block','dirt','podzol','coarse_dirt','moss_block','stone','sand'];
export function clearColumn([x,y,z],read){
  return supports.includes(read(x,y-1,z)) && read(x,y,z)==='air' && read(x,y+1,z)==='air';
}
export function selectTree([px,y,pz],read){
  const start=[Math.floor(px),y,Math.floor(pz)];
  if(!start.every(Number.isSafeInteger)||Math.hypot(px-start[0]-.5,pz-start[2]-.5)>.2||!clearColumn(start,read))return;
  const paths=[[start]],seen=new Set([String(start)]);
  for(const path of paths){
    const [x,,z]=path.at(-1);
    for(const [dx,dz] of axes){
      const u=x+dx,v=z+dz,next=[u,y,v];
      if(seen.has(String(next)))continue;
      seen.add(String(next));
      const block=read(...next);
      if(['oak_log','birch_log'].includes(block)&&read(u,y+1,v)===block&&read(u,y+2,v)===block
          && supports.includes(read(u,y-1,v)))return {wood:block.slice(0,-4),target:next,path};
      if(path.length<=16&&clearColumn(next,read))paths.push([...path,next]);
    }
  }
}

// Server yaw=0 faces +Z; pitch grows downwards. Only the exposed side of
// the bottom log is valid. The player column is air at both eye and feet.
export function ray([x,y,z],[yaw,pitch],[a,b,c]){
  const dx=a-Math.floor(x),dz=c-Math.floor(z);
  if(y!==b||Math.abs(dx)+Math.abs(dz)!==1||!(pitch>0&&pitch<90))return false;
  const r=Math.PI/180,u=-Math.sin(yaw*r)*Math.cos(pitch*r),v=Math.cos(yaw*r)*Math.cos(pitch*r);
  const t=dx?(a+(dx<0?1:0)-x)/u:(c+(dz<0?1:0)-z)/v;
  const edge=dx?z+t*v-c:x+t*u-a,h=1.62-t*Math.sin(pitch*r);
  return t>0&&t<=4.5&&edge>.05&&edge<.95&&h>.05&&h<.95;
}
export function inventory(phase,wood,items){
  if(!['oak','birch'].includes(wood))return false;
  const stack={postMine:{item:wood+'_log',slot:0,count:1},postPlanks:{item:wood+'_planks',slot:9,count:4},postTable:{item:'crafting_table',slot:9,count:1}}[phase];
  return stack?equal(items,[stack]):['walk','aim','preMine'].includes(phase)&&equal(items,[]);
}
function spec(wood,phase){
  requireThat(['oak','birch'].includes(wood)&&['postPlanks','postTable'].includes(phase),'wrong-recipe');
  const [log,planks]=wood==='oak'?[134,36]:[136,38];
  return phase==='postPlanks'?[log,1,planks,4]:[planks,4,333,1];
}
export function recipe(options,wood,phase){
  const [input,cost,out,gain]=spec(wood,phase);
  const item=(v,id,count)=>v?.id===id&&v.count===count&&v.metadata==null;
  const allowed=options.filter(r=>!r.outShape&&r.requiresTable===false&&item(r.result,out,gain)
    &&r.delta?.length===2&&item(r.delta[0],input,-cost)&&item(r.delta[1],out,gain)
    &&(cost===1?!r.inShape&&r.ingredients?.length===1&&item(r.ingredients[0],input,-1)
      :!r.ingredients&&r.inShape?.length===2&&r.inShape.every(row=>row.length===2&&row.every(i=>item(i,input,1)))));
  requireThat(allowed.length===1,'non-unique-recipe');return allowed[0];
}
export function order(phase,recovered=false){
  return phase==='postPlanks'?[[36,0],[4,1],[0,0],[9,0]]:[[recovered?36:9,0],[1,1],[2,1],[3,1],[4,1],[0,0],[9,0]];
}
// Client predictions constrain the packet we let through, never confirm a
// transaction. Java 26.1 uses optional HashedSlot; encode empty as absent.
export function clickGuard(wood,phase,recovered=false){
  const [input,cost,out,gain]=spec(wood,phase),steps=order(phase,recovered);
  let n=0,failed=false;
  const normalize=(v,id,count)=>{
    requireThat(v?.itemCount===count&&v.components?.length===0&&v.removeComponents?.length===0
      && (count?v.itemId===id:v.itemId==null),'wrong-stack');
    return count?{itemCount:count,itemId:id,components:[],removeComponents:[]}:null;
  };
  return p=>{
    requireThat(!failed&&n<steps.length,'spent-click');failed=true;
    const [slot,mouseButton]=steps[n];
    requireThat(p.windowId===0&&p.mode===0&&Number.isSafeInteger(p.stateId)&&p.stateId>=0
      &&p.slot===slot&&p.mouseButton===mouseButton&&p.changedSlots.length===1&&p.changedSlots[0].location===slot,'click-scope');
    const item=slot===9&&n?normalize(p.changedSlots[0].item,out,gain):normalize(p.changedSlots[0].item,input,mouseButton);
    const cursorItem=n<=cost?normalize(p.cursorItem,input,cost-n):normalize(p.cursorItem,out,slot===0?gain:0);
    n++;failed=false;return {...p,changedSlots:[{location:slot,item}],cursorItem};
  };
}
