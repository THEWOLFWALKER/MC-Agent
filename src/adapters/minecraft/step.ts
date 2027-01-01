import { setTimeout as delay } from 'node:timers/promises';
import { requireFact as check } from './inventory.js';
import { samePoint } from './harvest.js';
import type { BlockPos } from '../../motor/types.js';
import type { MotionPlan, WorldObservation } from '../../motor/contracts.js';

export type Ground = ReadonlyMap<string,string>;
const axes = [[1,0],[-1,0],[0,1],[0,-1]];
function at(map: Ground, p: BlockPos, dy = 0) { return map.get(`${p.x},${p.y+dy},${p.z}`); }
export function footing(name?: string) { return !!name && /^(grass_block|dirt|stone|granite|andesite|diorite)$/.test(name); }
export function clearPath(from: BlockPos, to: BlockPos, cells: Ground) {
  return Math.abs(from.x-to.x)+Math.abs(from.z-to.z) === 1 && Math.abs(to.y-from.y) <= 1
    && [from,to].every(p => footing(at(cells,p,-1)) && [0,1,2].every(dy => at(cells,p,dy) === 'air')
      && (p.y === Math.max(from.y,to.y) || at(cells,p,3) === 'air'));
}
/** Probe exactly one supported step only if the acquired view already shows a plausible material. */
export function approach(start: BlockPos, block: string, cells: Ground) {
  return approachTarget(start,block,cells)?.stand;
}
export function approachTarget(start: BlockPos, block: string, cells: Ground) {
  for (const dy of [0,-1]) for (const [dx,dz] of axes) {
    const next = { x:start.x+dx,y:start.y+dy,z:start.z+dz };
    if (!clearPath(start,next,cells)) continue;
    for (const [x,z] of axes) for (const y of [0,1]) {
      const target = { x:next.x+x,y:next.y+y,z:next.z+z };
      if ((target.x !== start.x || target.z !== start.z) && at(cells,target) === block && at(cells,target,1) === 'air') return {stand:next,target};
    }
  }
}
export function terrain(frame: WorldObservation) {
  return new Map([...frame.cells].map(([key,c]) => [key, c.block ?? 'unknown']));
}
/** Short physics feedback envelope for the ordinary protocol client. Never teleports or edits velocity. */
export function coast(distance: number, advance: number, side: number, h: number, rise: number, ground: boolean, ticks: number) {
  check([-1,0,1].includes(rise) && ticks<=36 && Math.abs(side)<.25 && distance>-.26 && distance<1.28
    && Math.abs(advance)<.24 && h>=Math.min(0,rise)-.01 && h<=(rise===1?1.27:.01), 'motion-envelope');
  if (ground && Math.abs(h-rise)<.01 && Math.abs(distance-1)<.19 && Math.abs(advance)<.025) return 'settled';
  return distance+(rise<0?3.5:ground?2.15:3.2)*advance>=.9 ? 'coast' : 'forward';
}
export async function walkCell(bot: any, plan: MotionPlan, from: BlockPos, guard: (beforeFirstKey?:boolean) => void) {
  check(plan.intent.kind === 'walk' || plan.intent.kind === 'jump', 'step-only');
  const to = plan.intent.toward, dx = to.x-from.x, dz = to.z-from.z, rise = to.y-from.y;
  check((plan.intent.kind === 'jump') === (rise === 1) && Math.abs(dx)+Math.abs(dz) === 1 && Math.abs(rise)<=1, 'step-intent');
  const origin = bot.entity.position.floored().offset(.5,0,.5);
  guard(true);
  await bot.lookAt(bot.entity.position.offset(dx,bot.entity.eyeHeight,dz),true);
  guard(true);
  await delay(125); guard(true);
  let ticks = 0, coasting = false;
  try {
    bot.setControlState(rise===1?'jump':'forward',true);
    await new Promise<void>((resolve,reject) => {
      const finish = (error?: unknown) => { clearTimeout(timer); bot.off('physicsTick',tick); error ? reject(error) : resolve(); };
      const tick = () => {
        try {
          guard();
          const e = bot.entity, p = e.position.minus(origin), d = p.x*dx+p.z*dz, speed = e.velocity.x*dx+e.velocity.z*dz;
          const decision = coast(d,speed,p.x*dz-p.z*dx,p.y,rise,e.onGround,++ticks);
          if (decision === 'settled') return finish();
          if (rise===1 && ticks===1) { check(!e.onGround,'jump-not-started'); bot.setControlState('jump',false); guard(); bot.setControlState('forward',true); }
          if (decision === 'coast' && !coasting) { coasting = true; bot.setControlState('forward',false); }
          if (e.onGround && coasting && Math.abs(speed)<.009 && d<.80) { coasting = false; guard(); bot.setControlState('forward',true); }
        } catch (e) { finish(e); }
      };
      const timer = setTimeout(() => finish(Error('candidate-step-timeout')),2200);
      bot.on('physicsTick',tick);
    });
  } finally { bot.clearControlStates(); }
  await delay(300); guard();
  check(bot.entity.onGround && samePoint(bot.entity.position.floored(),to),'step-not-settled');
}
