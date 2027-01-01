import {requireThat as check} from './wood.mjs';
import {below,free} from './stair.mjs';
import {rock,floor,unstable,exposed} from './kiln.mjs';

const north=[0,-1],west=[-1,0],south=[0,1],east=[1,0];
const offset=([x,y,z],[dx,dz],h=0)=>[x+dx,y+h,z+dz];
const around=[west,north,south,east];
export function openFlight(home,get){
  const steps=[home];
  for(let i=0;i<3;i++){
    const next=around.map(d=>offset(steps.at(-1),d,-1)).find(p=>floor(get(below(p)))&&[0,1,2,3].every(h=>free(get(below(p,-h)))));
    if(!next)return [];steps.push(next);
  }
  return steps;
}
// No ore lookahead. A face needs dry immediate neighbours and a solid floor.
export function safeFace(p,get){
  return rock(get(p))&&!unstable(get(below(p,-1)))&&around.every(d=>get(offset(p,d))&&!['water','lava'].includes(get(offset(p,d))));
}
export async function smelt(io){
  const {home,bench,get,foot,inv,at,near,observe,dig,move,open,close,recipe,place,kiln,pause,log,day,food,budget}=io;
  const count=name=>inv().filter(i=>i.item===name).reduce((s,i)=>s+i.count,0);
  const wood=offset(home,south),work=async (kind,test)=>{await open(bench,'crafting_table');await recipe(kind,test);await close(bench,'crafting_table');};
  check(near(home,foot()),'not-at-base');
  await observe('camp',[at(bench,'crafting_table'),at(below(home),get(below(home)))],a=>a.some(i=>i.item==='stone_pickaxe'&&i.damage<100));
  const path=openFlight(home,get);check(path.length===4,'no-stair');log({stage:'stairs',path});
  const collect=async()=>{
    for(const p of exposed(foot(),get,count('coal')<2)){
      if(get(p)==='iron_ore'&&count('raw_iron')>=3||get(p)==='coal_ore'&&count('coal')>=2)continue;
      if(safeFace(p,get)&&await io.visible(p))await dig(p);
    }
  };
  const established=get(wood)==='furnace';
  if(established){
    await pause(800);await observe('baseInventory',[at(wood,'furnace')]);
    if(count('stick')<2&&count('oak_planks')>=2)await recipe('sticks',()=>count('stick')>=4);
    const trail=[home];
    for(const next of path.slice(1)){await move(next);trail.push(next);}
    // Follow existing open cells first. New headings target only the next
    // face, not hidden ore; the safety scan never ranks a hidden mineral.
    for(let i=0;i<24&&day()<10400&&food()>=15&&budget()>90;i++){
      await collect();if(count('raw_iron')>=3)break;
      const next=offset(foot(),west),head=below(next,-1);
      if(!floor(get(below(next)))||[head,next].some(p=>!free(get(p))&&!safeFace(p,get))){log({stage:'blocked-face',next});break;}
      for(const p of [head,next])if(!free(get(p)))await dig(p);
      await move(next);trail.push(next);
    }
    await collect();await pause(650);await observe('explored',[at(below(foot()),get(below(foot())))]);
    for(const p of trail.slice(0,-1).reverse())await move(p);
  }
  if(!established&&get(wood)==='air'&&!count('furnace')&&count('oak_log')===0){
    for(const h of [3,4]){
      const p=below(wood,-h);if(get(p)!=='oak_log')break;
      await dig(p);await pause(550);
    }
    if(count('oak_log')<1&&[0,1,2].every(h=>free(get(below(wood,-h))))){await move(wood);await pause(500);await move(home);}
    await observe('fuelWood',[at(wood,'air')]);
  }
  if(count('cobblestone')<8&&!count('furnace')&&get(wood)!=='furnace'){
    const trail=[home];
    for(const next of path.slice(1)){await move(next);trail.push(next);}
    // Advance only through faces open to the current player; use the same
    // trace in reverse for the walk home, leaving the stair supports intact.
    for(let i=0;i<10&&day()<9300&&food()>=15&&budget()>100;i++){
      await collect();
      if(count('cobblestone')>=8)break;
      const next=offset(foot(),west),head=below(next,-1);
      if(!floor(get(below(next)))||[head,next].some(p=>!free(get(p))&&!safeFace(p,get)))break;
      for(const p of [head,next])if(!free(get(p)))await dig(p);
      await move(next);trail.push(next);
    }
    await collect();await pause(450);await observe('supplies',[at(below(foot()),get(below(foot())))]);
    for(const p of trail.slice(0,-1).reverse())await move(p);
  }
  check(near(foot(),home),'return-first');
  if(get(wood)!=='furnace'){
    if(!count('furnace'))await work('furnace',a=>a.some(i=>i.item==='furnace'&&i.slot<9));
    await place(wood,'furnace');
  }
  const inspect=async (phase,test)=>observe(phase,[at(wood,'furnace')],(_,r)=>r.furnace&&test(r.furnace));
  async function fire(input,n,output,name,fuel){
    const w=await open(wood,'furnace');check(w.furnace?.inventory.length===0,'occupied-kiln');
    const before=count(name);
    const fuelName={36:'oak_planks',897:'coal',898:'charcoal'}[fuel];
    await kiln(fuel,1,1);await inspect('loadedFuel',f=>f.inventory.some(i=>i.slot===1&&i.item===fuelName&&i.count===1));
    await kiln(input,0,n);await inspect('ignition',f=>f.burnRemaining>0&&f.cookTotal>0&&f.inventory.some(i=>i.slot===0&&i.item===(input===134?'oak_log':'raw_iron')&&i.count===n));
    const deadline=performance.now()+n*15000+4000;
    while(true){
      check(performance.now()<deadline,'kiln-timeout');await pause(2000);
      const {furnace:f}=await inspect('cooking',()=>true);
      if(f.inventory.some(i=>i.slot===2&&i.item===name&&i.count===n)&&!f.inventory.some(i=>i.slot===0))break;
      check(f.burnRemaining>0,'fuel-spent');
    }
    await kiln(output,2,n);await inspect('product',f=>f.inventory.length===0&&count(name)===before+n);await close(wood,'furnace');
  }
  if(!established&&count('oak_log'))await fire(134,1,898,'charcoal',36);
  if(count('raw_iron')&&(count('coal')||count('charcoal'))){
    await fire(904,Math.min(3,count('raw_iron')),905,'iron_ingot',count('coal')?897:898);
    if(count('iron_ingot')>=3&&count('stick')>=2)await work('iron',()=>count('iron_pickaxe')===1);
  }
  await observe('complete',[at(bench,'crafting_table'),at(wood,'furnace')]);
}
