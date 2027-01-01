import {below,free} from './stair.mjs';
import {floor,unstable,exposed} from './kiln.mjs';
import {requireThat as check} from './wood.mjs';
export const clear=n=>free(n)||n==='torch';
const dry=(p,get)=>[[1,0],[-1,0],[0,-1],[0,1]].every(([dx,dz])=>{
  const n=get([p[0]+dx,p[1],p[2]+dz]);return n&&!['water','lava'].includes(n);
});
export function nextCut([x,y,z],get){
  const foot=[x,y-1,z-1],support=below(foot);
  if(!floor(get(support))||!floor(get(below(support))))return;
  const digs=[];
  for(const h of [3,2,1,0]){
    const p=below(foot,-h),type=get(p);
    if(clear(type))continue;
    // Look only for hazards beside a prospective cut. Never query a hidden
    // mineral to choose a heading. Each dig still needs a visible cursor hit.
    if(!floor(type)||unstable(get(below(p,-1))))return;
    if(!dry(p,get))return;
    digs.push(p);
  }
  return {foot,support,digs};
}
export async function prospect(io,path,work,count){
  const {inv,day,food,budget,foot,move,recipe,observe,get,at,dig,visible,place,pause,log}=io;
  const damage=()=>inv().find(i=>i.item==='stone_pickaxe'&&i.slot===3)?.damage;
  if(!count('torch')&&count('charcoal')&&count('stick')>=4)await recipe('charTorch',()=>count('torch')===4);
  if(count('oak_log')&&count('oak_planks')<2)await recipe('boards',()=>count('oak_planks')>=4);
  if(count('stick')<4&&count('oak_planks')>=4)await recipe('sticks',()=>count('stick')>=4);
  if(count('stone_pickaxe')===1&&count('stick')>=4&&count('cobblestone')>=3)await work('stone',()=>count('stone_pickaxe')===2);
  check(count('stick')>=2&&count('oak_planks')>=2&&count('stone_pickaxe')>=1,'unprepared');
  const trail=[path[0]];
  for(const p of path.slice(1)){await move(p);trail.push(p);}
  const gather=async()=>{
    for(const p of exposed(foot(),get,count('coal')<2)){
      if(get(p)==='iron_ore'&&count('raw_iron')>=3||get(p)==='coal_ore'&&count('coal')>=2)continue;
      if(dry(p,get)&&await visible(p))await dig(p);
    }
  };
  for(let i=0;i<18&&damage()<121&&budget()>115&&day()<9000&&food()>=15;i++){
    await gather();if(count('raw_iron')>=3)break;
    const cut=nextCut(foot(),get);if(!cut){log({stage:'unsafe-face',at:foot()});break;}
    for(const p of cut.digs){if(!await visible(p)){log({stage:'obstructed',at:p});break;}await dig(p);}
    if(![0,1,2,3].every(h=>clear(get(below(cut.foot,-h)))))break;
    const prev=foot();await move(cut.foot);trail.push(cut.foot);
    if(i%5===0&&count('torch')&&get(prev)==='air'&&inv().some(i=>i.slot<9&&i.item==='torch'))await place(prev,'torch');
  }
  await gather();await pause(600);await observe('turnAround',[at(below(foot()),get(below(foot())))]);
  for(const p of trail.slice(0,-1).reverse())await move(p);
}
