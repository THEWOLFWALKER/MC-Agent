const axes = [[1,0],[-1,0],[0,1],[0,-1]];

export function reserveJoin(signal,reserve) {
  signal.throwIfAborted();
  if (reserve('join')!==true) throw Error('already-joined');
  signal.throwIfAborted();
}

// Java 26.1 play/difficulty is already decoded by the protocol mapper.
// The locked plugin indexes an array with that string and can lose it.
export function joinReadiness() {
  let seen=false, invalid=false, value;
  return {
    receive(phase,name,packet) {
      if(phase!=='play' || name!=='difficulty' || invalid)return;
      seen=true;
      value=packet?.difficulty;
      if(value!=='normal')invalid=true;
    },
    get invalid(){return invalid;},
    report({identified,spawned,positioned,grounded,inventory,clock},plugin) {
      const flags={identified,spawned,positioned,grounded,inventory,clock};
      const difficultyOK=seen && !invalid && value==='normal' && (plugin===undefined || plugin==='normal');
      return {...flags,difficultyOK,difficultySeen:seen,difficultyType:typeof value,
        difficulty:['normal','peaceful','easy','hard'].includes(value)?value:'unknown',
        ready:difficultyOK && Object.values(flags).every(v=>v===true)};
    },
  };
}
const solid = name => /^(?:stone|red_sandstone|sandstone|red_sand|dirt|(?:[a-z_]+_)?terracotta)$/.test(name ?? '');

// Deliberately restricted to an already supported stand. No route, jumps,
// diagonal movement, tunnelling or mining the block under the player's feet.
export function selectFace(p, read, held) {
  const x=Math.floor(p.x), y=p.y, z=Math.floor(p.z);
  if (![x,y,z].every(Number.isSafeInteger) || Math.abs(p.x-x-.5)>.2 || Math.abs(p.z-z-.5)>.2
    || !solid(read(x,y-1,z)) || read(x,y,z)!=='air' || read(x,y+1,z)!=='air') return;
  const options=[];
  for(const [dx,dz] of axes){
    const a=x+dx,b=z+dz;
    const block=read(a,y,b);
    if (!['red_sand','dirt'].includes(block) || (held && held!==block)
      || read(a,y+1,b)!=='air' || !solid(read(a,y-1,b))) continue;
    if (axes.some(([i,j])=>[0,1].some(k=>{
      const name=read(a+i,y+k,b+j);
      return name!=='air' && !solid(name);
    }))) continue;
    options.push({target:[a,y,b],block});
  }
  const distance=({target:[a,,b]})=>Math.hypot(a+.5-p.x,b+.5-p.z);
  return options.sort((a,b)=>distance(a)-distance(b))[0];
}

// The body only walks one cardinal edge. The reach may turn at the stand;
// this never authorizes a diagonal walk or an initially adjacent dig.
export function emptyBush(b){
  return b?.name==='dead_bush' && b.type===132 && b.stateId===2250 && b.boundingBox==='empty'
    && Array.isArray(b.shapes) && b.shapes.length===0;
}
export function selectApproach(p, read, held, verifyRear) {
  const x=Math.floor(p.x), y=p.y, z=Math.floor(p.z);
  const origin=[x,y,z];
  const safe=(a,b,fx,fz)=>solid(read(a,y-1,b)) && read(a,y,b)==='air' && read(a,y+1,b)==='air'
    && axes.every(([dx,dz])=>[0,1].every(dy=>{
      const name=read(a+dx,y+dy,b+dz);
      // A rear cell projects to [-1.5,-.5] along the signed edge. The
      // horizontal walk and the distinct reach project forward, never here.
      return name==='air' || solid(name) || (name==='dead_bush' && a===x && b===z && dy===0 && dx===-fx && dz===-fz
        && verifyRear?.(a+dx,y,b+dz)===true);
    }));
  if(!origin.every(Number.isSafeInteger) || Math.hypot(p.x-x-.5,p.z-z-.5)>.18)return;
  for(const [dx,dz] of axes){
    const stand=[x+dx,y,z+dz];
    if(!safe(x,z,dx,dz) || !safe(stand[0],stand[2]))continue;
    const face=selectFace({x:stand[0]+.5,y,z:stand[2]+.5},read,held);
    if(face && Math.abs(face.target[0]-x)+Math.abs(face.target[2]-z)===2)return {origin,stand,...face};
  }
}

export function corridorPose(p,{origin:[x,y,z],stand:[a,,b]}) {
  const forward=(p.x-x-.5)*(a-x)+(p.z-z-.5)*(b-z);
  const side=(p.x-x-.5)*(b-z)-(p.z-z-.5)*(a-x);
  return p.y===y && Math.abs(side)<.2 && forward>=-.2 && forward<=1.2;
}

export function allowedMotion(intent,{origin:[x,,z],stand:[a,y,b]}) {
  if(intent.kind==='turn')return intent.targetYaw===Math.atan2(b-z,a-x)*180/Math.PI;
  const d=intent.direction, t=intent.toward;
  return intent.kind==='walk' && d?.x===a-x && d.y===0 && d.z===b-z && t?.x===a && t.y===y && t.z===b;
}
