import {supports,clearColumn,requireThat as check} from './wood.mjs';
const full=(p,read)=>clearColumn(p,read)&&read(p[0],p[1]+2,p[2])==='air';
export function edgeSafe({origin:a,stand:b},read){
  if(!a.every(Number.isSafeInteger)||!b.every(Number.isSafeInteger))return false;
  const dy=b[1]-a[1],d=Math.abs(a[0]-b[0])+Math.abs(a[2]-b[2]);
  return (d===1||!d&&!dy)&&(dy===0||dy===1&&read(a[0],a[1]+3,a[2])==='air')&&full(a,read)&&full(b,read);
}
// The only terrain input is a live, loaded-cell lookup. Strictly increasing
// steps mean total rise == number of jumps, so visited XYZ suffices.
export function planRise([x,y,z],read){
  const start=[Math.floor(x),y,Math.floor(z)];
  if(!start.every(Number.isSafeInteger)||Math.hypot(x-start[0]-.5,z-start[2]-.5)>.18||!full(start,read))return;
  const queue=[[start]],seen=new Set([String(start)]);
  for(const path of queue){
    const origin=path.at(-1),[a,b,c]=origin;
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const u=a+dx,v=c+dz,block=read(u,b,v);
      if(['oak_log','birch_log'].includes(block)&&supports.includes(read(u,b-1,v))
        &&read(u,b+1,v)===block&&read(u,b+2,v)===block)return {wood:block.slice(0,-4),target:[u,b,v],path};
      if(path.length>16)continue;
      for(let h=b;h<=y+1;h++){
        const stand=[u,h,v];if(seen.has(String(stand))||!edgeSafe({origin,stand},read))continue;
        seen.add(String(stand));queue.push([...path,stand]);
      }
    }
  }
}

// A 0.6-wide standing AABB stays in the two cleared columns within this
// envelope. Its top is at most 1.27+1.8 above takeoff; y+3 must be clear.
export function progress({origin:[a,b,c],stand:[u,v,w]},samples){
  const dx=u-a,dz=w-c,jump=v-b===1;
  const along=([x,,z])=>(x-a-.5)*dx+(z-c-.5)*dz;
  const {pos,vel,ground,collision,health}=samples.at(-1);
  const d=along(pos),side=(pos[0]-a-.5)*dz-(pos[2]-c-.5)*dx;
  const advance=vel[0]*dx+vel[2]*dz,h=pos[1]-b;
  check(samples.length<=24&&health===20&&collision===false&&Math.abs(side)<.19&&d>=-.19&&d<=1.19
    &&Math.hypot(vel[0],vel[2])<.23&&advance>=-.001&&Math.abs(vel[1])<.45,'unsafe-motion');
  const prev=samples.at(-2);
  if(prev)check(d>=along(prev.pos)-.001&&d-along(prev.pos)<.23&&Math.abs(pos[1]-prev.pos[1])<.43,'pose-jump');
  if(jump){
    check(h>0&&h<=1.27&&(h>=1||d<=.199)&&(!ground||h===1&&d>.21)&&(!prev?.ground||ground),'unsafe-arc');
    if(!prev)check(!ground&&h>.4&&h<.43&&vel[1]>.3,'failed-takeoff');
    if(!ground)check(samples.length<=11,'airtime');
  }else check(ground&&h===0,'lost-support');
  if(ground&&Math.hypot(vel[0],vel[2])<.02&&Math.hypot(d-1,side)<=.18)return 'landed';
  // Conservative horizontal deceleration on ordinary full-cube blocks.
  return ground&&d+2.15*advance>=.9?'coast':'advance';
}

export async function drive({bot,route,signal,reserve,edge,safe,fresh,release,log,flight}){
  const rise=route.origin[1]!==route.stand[1];
  check(reserve('walk'+edge)===true&&(!rise||reserve('jump')===true),'spent-motion');
  const samples=[];
  let coast=false,prev=performance.now();
  try{
    await new Promise((resolve,reject)=>{
      function done(error){
        clearTimeout(timeout);bot.off('physicsTick',tick);signal.removeEventListener('abort',abort);
        flight.close();release();if(error)reject(error);else resolve();
      }
      const abort=()=>done(Error('motion-revoked'));
      const tick=()=>{
        try{
          signal.throwIfAborted();safe('walk');
          const now=performance.now(),ms=now-prev;prev=now;
          check(ms>0&&ms<=125,'motion-gap');
          const e=bot.entity,vec=p=>[p.x,p.y,p.z];
          const sample={pos:vec(e.position),vel:vec(e.velocity),health:bot.health,ground:e.onGround,
            collision:e.isCollidedHorizontally,ms,jump:bot.getControlState('jump'),forward:bot.getControlState('forward')};
          samples.push(sample);
          const launch=rise&&samples.length===1;
          check(sample.jump===launch&&sample.forward===(!launch&&!coast),'changed-control');
          const action=progress(route,samples);
          if(sample.ground)flight.close();
          if(launch){bot.setControlState('jump',false);fresh();signal.throwIfAborted();bot.setControlState('forward',true);}
          if(action==='landed')return done();
          if(action==='coast'&&!coast){coast=true;bot.setControlState('forward',false);}
          check(!coast||action!=='advance','missed-landing');
        }catch(e){done(e);}
      };
      const timeout=setTimeout(abort,1450);signal.addEventListener('abort',abort,{once:true});bot.on('physicsTick',tick);
      try{fresh();signal.throwIfAborted();if(rise)flight.open(route);bot.setControlState(rise?'jump':'forward',true);}catch(e){done(e);}
    });
  }finally{release();log({stage:'released',edge,rise,samples,clear:!bot.getControlState('forward')&&!bot.getControlState('jump')});}
}
