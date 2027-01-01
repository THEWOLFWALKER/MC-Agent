import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { z } from 'zod';
import { bodyContextKey } from '../contracts/context.js';
import type { BodyContext } from '../contracts/index.js';
import type { BodyPort, ObservedCell, WorldObservation } from './contracts.js';
import type { Binding } from './observation-authority.js';

// Disabled in every ordinary build, including the production factory. No
// caller-provided key, registration callback, environment or runtime switch.
// The one-purpose lab bundle pins an independent observer at build time.
const experimentalPin: string | undefined = undefined;
const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const signed = z.object({
  nonce: z.string().regex(/^[a-f0-9]{64}$/), target: vector,
  player: z.literal('FecProbe26'), world: z.literal('lab-vanilla-261'), dimension: z.literal('minecraft:overworld'),
  at: z.number().int().safe().positive(), tick: z.number().int().safe().positive(), entity: z.number().int().positive(),
  inventory: z.array(z.object({ item: z.enum(['red_sand','dirt']), slot: z.literal(0), count: z.number().int().min(1).max(64) }).strict()).max(1),
  pos: vector, ground: z.literal(true), motion: vector, rotation: z.tuple([z.number().finite(), z.number().finite()]),
  feet: z.literal('air'), head: z.literal('air'), block: z.enum(['red_sand','dirt','air']),
  support: z.string().regex(/^(?:stone|red_sandstone|sandstone|red_sand|dirt|(?:[a-z_]+_)?terracotta)$/),
}).strict();

const column = signed.pick({ support:true, feet:true, head:true });
const walking = signed.extend({ origin:vector, stand:vector, corridor:z.object({origin:column,stand:column}).strict() });
type Approach = {origin:number[];stand:number[]};
type Request = { nonce: string; target: number[] } & Partial<Approach>;
type Inputs = {
  body: BodyPort; target: number[]; block: 'red_sand' | 'dirt'; entity: number; before: number; signal: AbortSignal;
  wireComplete(): boolean;
  route?: Approach;
  query(request: Request): Promise<{ payload: string; signature: string }>;
};
type Scope = { sample(): Promise<WorldObservation>; walk():void; dispatch(command: string): void };
type Session = { body: BodyPort; binding: Binding; current?: WorldObservation; valid(): boolean };
const local = new AsyncLocalStorage<Session>();
const used = new WeakSet<BodyPort>();

export function witnessedStand(body: BodyPort): boolean {
  const scope = local.getStore();
  return !!scope && scope.body === body && !!scope.current && !!gatherBinding(scope.current,body);
}

/** Does not trust structural equality, transferable frames, or a source tag. */
export function gatherBinding(frame: WorldObservation, body?: BodyPort, context?: BodyContext): Binding | undefined {
  const scope = local.getStore();
  if (!scope || scope.current !== frame || (body && scope.body !== body) || !scope.valid()
      || (context && bodyContextKey(context) !== scope.binding.context)
      || performance.now() - frame.observedAt > 500) return;
  return scope.binding;
}

export async function runGatherExperiment<T>(input: Inputs, run: (scope: Scope) => Promise<T>): Promise<T> {
  if (!experimentalPin) throw new Error('experimental-gather-disabled');
  const key = createPublicKey({ key: Buffer.from(experimentalPin,'base64'), format: 'der', type: 'spki' });
  const { body, query, block, before, entity, signal, wireComplete } = input;
  const target = Object.freeze([...input.target]);
  const route = input.route && {origin:[...input.route.origin],stand:[...input.route.stand]};
  const context = Object.freeze({ ...body.context });
  if (local.getStore() || used.has(body) || !context.connectionEpoch || !context.bodyEpoch || signal.aborted
      || context.accountId !== 'FecProbe26' || context.serverProfileId !== 'vanilla-26.1-lab'
      || context.worldGenerationId !== 'lab-vanilla-261' || context.dimension !== 'minecraft:overworld'
      || !['red_sand','dirt'].includes(block) || !Number.isInteger(before) || before < 0 || before > 63
      || target.length !== 3 || !target.every(Number.isSafeInteger)) throw new Error('bad-experiment-scope');
  used.add(body);
  const binding = Object.freeze({ context: bodyContextKey(context), observer: query, id: randomUUID() });
  let active = true, pending = false, lastTick = -1, command: string | undefined;
  let origin: z.infer<typeof signed> | undefined;
  const expires = performance.now() + 20_000;
  const session: Session = { body, binding, valid() {
    if (signal.aborted || performance.now() >= expires || body.source !== 'observed-server'
      || bodyContextKey(body.context) !== binding.context || (session.current?.lastCommandId && !wireComplete())) active = false;
    return active && local.getStore() === session;
  } };
  const check = (ok: unknown) => { if (!ok) { active = false; throw new Error('unverified-experiment'); } };
  let walked=false, arrived=false;
  let columns: string | undefined, arrival: number[] | undefined;
  if (route) {
    const distance=(p:number[],q:readonly number[])=>Math.abs(p[0]-q[0])+Math.abs(p[2]-q[2]);
    check([route.origin,route.stand].every(p=>p.length===3 && p.every(Number.isSafeInteger) && p[1]===target[1])
      && distance(route.origin,route.stand)===1 && distance(route.stand,target)===1 && distance(route.origin,target)===2);
  }
  async function read() {
    check(session.valid());
    const nonce = randomBytes(32).toString('hex');
    const start = performance.now(), wall = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('witness-timeout')), 500);
    });
    const { payload, signature } = await Promise.race([timeout, query({ nonce, target: [...target],
      ...(route ? {origin:[...route.origin],stand:[...route.stand]} : {}) })])
      .finally(() => clearTimeout(timer));
    check(session.valid() && typeof payload === 'string' && payload.length <= 2048 && typeof signature === 'string'
      && signature.length === 88 && verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64')));
    const r = (route ? walking : signed).parse(JSON.parse(payload));
    const now = Date.now();
    check(r.nonce === nonce && r.target.every((n,i) => n === target[i]) && r.entity === entity && r.tick > lastTick
      && r.at >= wall && r.at <= now && now - wall <= 500 && performance.now() - start <= 500);
    const [x,y,z] = r.pos, a = Math.floor(x), b = Math.floor(z);
    const count = r.inventory[0]?.count ?? 0;
    check(y === target[1] && (!count || r.inventory[0]?.item === block)
      && count === before + (command ? 1 : 0) && r.block === (command ? 'air' : block));
    lastTick = r.tick;
    origin ??= r;
    const speed=Math.hypot(r.motion[0],r.motion[2]);
    if (route) {
      const w=walking.parse(r);
      const [ox,,oz]=route.origin,[sx,,sz]=route.stand;
      const along=(x-ox-.5)*(sx-ox)+(z-oz-.5)*(sz-oz);
      const side=(x-ox-.5)*(sz-oz)-(z-oz-.5)*(sx-ox);
      const atStand=a===sx && b===sz;
      columns ??= JSON.stringify(w.corridor);
      check(w.origin.every((n,i)=>n===route.origin[i]) && w.stand.every((n,i)=>n===route.stand[i])
        && (atStand || (a===ox && b===oz)) && Math.abs(side)<.2 && along>=-.2 && along<=1.2
        && w.corridor[atStand?'stand':'origin'].support===r.support && columns===JSON.stringify(w.corridor)
        && speed<.25 && (walked || (!atStand && speed<.02 && Math.hypot(x-origin.pos[0],z-origin.pos[2])<.025)));
      arrived=walked && atStand && speed<.02 && Math.hypot(x-sx-.5,z-sz-.5)<=.2;
      if(command)check(arrived && arrival && Math.hypot(x-arrival[0],z-arrival[2])<.025);
      else arrival=arrived?r.pos:undefined;
      return {r,start,corridor:w.corridor};
    }
    check(Math.abs(a-target[0])+Math.abs(b-target[2])===1 && Math.abs(x-a-.5)<=.2 && Math.abs(z-b-.5)<=.2
      && speed<.02 && origin.support===r.support && Math.hypot(...r.pos.map((n,i)=>n-origin!.pos[i]))<.025);
    return {r,start,corridor:undefined};
  }
  const scope: Scope = {
    walk() {
      check(route && !walked && !command && !pending && session.current && gatherBinding(session.current,body));
      walked=true;
    },
    dispatch(id) {
      check(id && !pending && !command && (!route || arrived) && session.current && gatherBinding(session.current,body));
      command = id;
    },
    async sample() {
      check(session.valid() && !pending && !session.current?.lastCommandId);
      pending = true;
      try {
        if (command) {
          check(wireComplete());
          const first = await read();
          await wait(250,undefined,{signal});
          check(wireComplete() && performance.now() - first.start >= 200);
        }
        const previousTick = lastTick;
        const {r,start,corridor} = await read();
        if (command) check(wireComplete() && lastTick - previousTick >= 4);
        const [x,y,z] = r.pos, a = Math.floor(x), b = Math.floor(z);
        const count = r.inventory[0]?.count ?? 0;
        const revision = String(lastTick);
        const cells = new Map<string,ObservedCell>();
        function add(x: number,y: number,z: number,name: string) {
          cells.set(`${x},${y},${z}`,Object.freeze({ pos: Object.freeze({x,y,z}), revision, block: name,
            cell: name === 'air' ? 'free' : 'blocked', shape: name === 'air' ? 'air' : 'full_cube' }));
        }
        add(a,y-1,b,r.support); add(a,y,b,r.feet); add(a,y+1,b,r.head); add(target[0],target[1],target[2],r.block);
        if (route && corridor) for(const k of ['origin','stand'] as const){
          const [u,v,w]=route[k];
          add(u,v-1,w,corridor[k].support);add(u,v,w,corridor[k].feet);add(u,v+1,w,corridor[k].head);
        }
        const view: ReadonlyMap<string,ObservedCell> = Object.freeze({
          size: cells.size, get: cells.get.bind(cells), has: cells.has.bind(cells), entries: cells.entries.bind(cells),
          values: cells.values.bind(cells), keys: cells.keys.bind(cells), [Symbol.iterator]: cells[Symbol.iterator].bind(cells),
          forEach(fn: Parameters<ReadonlyMap<string,ObservedCell>['forEach']>[0], self?: unknown) { for (const [k,v] of cells) fn.call(self,v,k,view); },
        });
        const frame: WorldObservation = Object.freeze({ context, dimension: r.dimension, revision, worldRevision: revision, observedAt: start,
          pose: Object.freeze({ x,y,z,yaw:route?r.rotation[0]+90:r.rotation[0],pitch:r.rotation[1] }), poseEvidence: 'server-anchor',
          velocity: Object.freeze({x:r.motion[0],y:r.motion[1],z:r.motion[2]}), supported: true, support: 'supported',
          freshness: 'current', gap: false, source: 'observed-server', threeDimensional: true, coordinateMapping: 'world-xyz',
          cells: view, inventoryEvidence: Object.freeze({evidence:'complete',count}), bindingGeneration: binding.id, lastCommandId: command });
        session.current = frame;
        return frame;
      } catch (error) { active = false; throw error; }
      finally { pending = false; }
    },
  };
  try { return await local.run(session, () => run(scope)); }
  finally { active = false; session.current = undefined; }
}
