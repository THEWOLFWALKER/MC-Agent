import {requireThat as check} from './wood.mjs';
export const below=([x,y,z],d=1)=>[x,y-d,z];
export const solid=n=>['dirt','grass_block','stone'].includes(n);
export const free=n=>['air','leaf_litter','short_grass'].includes(n);
export function stair(origin,get){
  const [x,y,z]=origin;
  // Limit the cut to three descending steps and a face reached without
  // digging underfoot. The caller rechecks each edge before walking it.
  for(const [dx,dz] of [[-1,0],[1,0],[0,-1],[0,1]]){
    const steps=[];
    for(let i=1;i<=3;i++){
      const foot=[x+dx*i,y-i,z+dz*i],support=below(foot);
      if(!solid(get(support))||!solid(get(below(support))))break;
      const digs=[];
      for(let k=3;k>=0;k--){const p=below(foot,-k);if(!free(get(p)))digs.push(p);}
      if(!digs.every(p=>solid(get(p)))||['water','lava','gravel','sand'].includes(get(below(foot,-4))))break;
      steps.push({foot,support,digs});
    }
    if(steps.length===3){
      const last=steps.at(-1).foot;
      const face=[last[0]+dx,last[1]+1,last[2]+dz];
      if(get(face)==='stone'&&solid(get(below(face)))&&solid(get(below(face,-1)))&&steps.flatMap(s=>s.digs).filter(p=>get(p)==='stone').length>=1)return steps;
    }
  }
  return [];
}
export function moveDecision({distance,advance,h,side,rise,ground,ticks}){
  check([-1,0,1].includes(rise)&&ticks<=36&&Math.abs(side)<.25&&distance>-.26&&distance<1.28&&Math.abs(advance)<.24&&h>=Math.min(0,rise)-.01&&h<=(rise===1?1.27:.01),'motion-envelope');
  if(ground&&Math.abs(h-rise)<.01&&Math.abs(distance-1)<.19&&Math.abs(advance)<.025)return 'settled';
  return distance+(rise<0?3.5:ground?2.15:3.2)*advance>=.9?'coast':'forward';
}
