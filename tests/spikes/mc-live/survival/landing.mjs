import {settled} from '../wire.mjs';
import {requireThat as check,inventory} from './wood.mjs';
import {edgeSafe} from './step.mjs';
export function passive(samples,elapsed){
  return samples.length>=20&&samples.at(-1).ms>=950&&settled(samples,elapsed)
    &&samples.every(s=>s.health===20&&s.distance<.025);
}
export function flightWindow(){
  let used=false,began,edge;
  const id=r=>String([...r.origin,...r.stand]);
  return {
    open(r,now=performance.now()){
      const [a,b,c]=r.origin,[x,y,z]=r.stand;
      check(!used&&y===b+1&&Math.abs(x-a)+Math.abs(z-c)===1,'invalid-flight');
      used=true;began=now;edge=id(r);
    },
    permits(r,now=performance.now()){return edge===id(r)&&now>=began&&now-began<=650;},
    close(){edge=undefined;}
  };
}
export function authorizePose(report,flight,route,now){
  if(report.grounded)return report.ready===true;
  return report.grounded===false&&flight.permits(route,now)
    &&['identified','spawned','positioned','inventory','clock','difficultyOK'].every(k=>report[k]===true);
}
// Live and locked-physics integration must run this same guard, not merely
// edgeSafe. The watch is attached BEFORE drive's synchronous tick listener.
export function sessionGuard({bot,signal,wire,username,report,flight,route,read,walking,clear,unconfirmed,center,target,block,stopped,end,wood,phase}){
  signal.throwIfAborted();const day=bot.time.clocks[bot.game.dimension],p=bot.entity.position;
  check(wire.ready&&bot._client.username===username&&bot.entity.id===wire.player&&bot.version==='26.1'
    &&bot.protocolVersion===775&&bot.game.dimension==='overworld'&&bot.game.gameMode==='survival'&&!bot.currentWindow
    &&bot.health===20&&bot.time.doDaylightCycle===true&&!bot.entity.isInWater&&!bot.entity.isInLava
    &&Number.isFinite(day?.rate)&&day.rate>0&&Number.isSafeInteger(day.totalTicks)&&day.totalTicks>=0&&day.totalTicks%24000<12500
    &&Number.isInteger(bot.time.timeOfDay)&&bot.time.timeOfDay>=0&&bot.time.timeOfDay<12500,'changed-session');
  check(authorizePose(report(),flight,route)&&(walking||bot.entity.onGround&&!bot.getControlState('jump')
    &&Math.min(p.distanceTo(center(route.origin)),p.distanceTo(center(route.stand)))<=.2),'unexpected-pose');
  check(edgeSafe(route,read)&&!['sneak','back','left','right','sprint'].some(k=>bot.getControlState(k))
    &&(walking?!bot.targetDigBlock:!bot.getControlState('forward')&&(unconfirmed||clear())),'changed-edge');
  check(!Object.values(bot.entities).some(e=>e.id!==bot.entity.id&&e.position.distanceTo(p)<8
    &&!(unconfirmed&&e.name==='item'&&e.position.distanceTo(center(target))<2)),'interference');
  check(read(target[0],target[1]+1,target[2])===block&&read(target[0],target[1]+2,target[2])===block,'changed-trunk');
  if(!unconfirmed)check(read(...target)===(stopped?'air':block),'target-changed');
  if(stopped)check(wire.summary().complete&&p.distanceTo(center(end))<=.2,'pickup-changed');
  if(phase){
    const items=bot.inventory.items().map(i=>({item:i.name,count:i.count,slot:i.slot>=36?i.slot-36:i.slot}));
    check(inventory(phase,wood,items)&&!bot.inventory.selectedItem&&bot.inventory.slots.slice(0,9).every(i=>!i),'wrong-inventory');
  }
}
export function installWatch(bot,safe,log,cancel){
  const watch=()=>{try{safe();}catch(e){log({stage:'guard',error:e.message});cancel();}};
  bot.on('physicsTick',watch);return watch;
}
