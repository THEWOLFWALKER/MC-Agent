// Offline only. This snapshot is never a source of live targets or inputs.
import {supports} from './wood.mjs';
export function analyse({player,columns,y0},up,down){
  const get=(x,y,z)=>columns[[x,z]]?.[y-y0];
  const queue=[[player.Pos.map(Math.floor)]],visited=new Set([String(queue[0][0])]);
  const boundary=new Map(),targets=new Map();
  for(const path of queue){
    const [x,y,z]=path.at(-1);
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const a=x+dx,b=z+dz,wood=get(a,y,b),target=[a,y,b];
      if(['oak_log','birch_log'].includes(wood)&&supports.includes(get(a,y-1,b))&&get(a,y+1,b)===wood&&get(a,y+2,b)===wood
        &&!targets.has(String(target)))targets.set(String(target),{target,wood,path});
      if(path.length>16)continue;
      if(!up&&!down&&!(wood==='air'&&get(a,y+1,b)==='air'&&supports.includes(get(a,y-1,b)))){
        boundary.set(String(target),wood!=='air'?wood:get(a,y+1,b)!=='air'?get(a,y+1,b):get(a,y-1,b));
      }
      for(let h=y-down;h<=y+up;h++){
        const next=[a,h,b];
        if(visited.has(String(next))||!supports.includes(get(a,h-1,b)))continue;
        if(get(a,h,b)!=='air'||get(a,h+1,b)!=='air'||((up||down)&&get(a,h+2,b)!=='air'))continue;
        if(h>y&&(get(x,y+2,z)!=='air'||get(x,y+3,z)!=='air'))continue;
        visited.add(String(next));queue.push([...path,next]);
      }
    }
  }
  const counts={};for(const kind of boundary.values())counts[kind]=(counts[kind]??0)+1;
  return {count:queue.length,depth:queue.at(-1).length-1,boundary:counts,routes:[...targets.values()]};
}
