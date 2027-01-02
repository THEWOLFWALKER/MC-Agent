import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { parseProfileConfig, type ProfileConfig } from '../../config/profile.js';
import type { ClientBridgeCapabilities } from '../../bridge/capabilities.js';
import { SystemClock, type BodyContext } from '../../contracts/index.js';
import { bodyContextKey } from '../../contracts/context.js';
import { RuntimeOwnershipLock } from '../../execution/ownership.js';
import type { BodyAdapter, BodyPort, ObservedCell, WorldObservation } from '../../motor/contracts.js';
import type { Binding } from '../../motor/observation-authority.js';
import { CraftingWindow } from './crafting-window.js';
import { PlayerInventory, quantity, requireFact as check, type StackList } from './inventory.js';
import { PlayerVitals } from './player-vitals.js';
import { mirrorEffectCount } from './player-effects.js';
import { BagContinuity, type BagRead } from './bag-continuity.js';
import { DropEvidence, expectedDrop, samePoint, selectTarget, adjacentExposure, aimDirection } from './harvest.js';
import { approach, approachTarget, clearPath, terrain, walkCell, footing } from './step.js';
import { Commission, type DirtOncePort } from './commission.js';
import { CommissionInventory } from './commission-inventory.js';
import type { CommissionPlan } from '../../persistence/player-commission.js';
export type { DirtOncePort } from './commission.js';
import type { BlockPos } from '../../motor/types.js';

export const minecraftProfile = 'minecraft-26.1-candidate';
export function requireCandidateSettings(config?: ProfileConfig) {
  config = parseProfileConfig(config, 'serve');
  check(config?.profile === minecraftProfile && config.allowMinecraftUpstream === true && config.targetHost === '127.0.0.1'
    && config.targetPort && config.targetPort >= 1024 && config.candidate && isAbsolute(config.candidate.root)
    && Object.keys(config).every(k => ['candidate','profile','targetHost','targetPort','allowMinecraftUpstream','allowModelNetwork'].includes(k)), 'configuration');
  const { root, username, world, materials, maxDigs = 0 } = config.candidate;
  check(!maxDigs || materials?.length, 'materials-required');
  return { root, username, world, maxDigs, materials: materials ?? [], port: config.targetPort,
    ...(config.candidate.allowApproach ? { allowApproach: true } : {}) };
}
const lock = '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164';
// Only use operator-installed, trusted npm ci trees. A version lock is not a sandbox for arbitrary JavaScript.
function loadCandidate(root: string) {
  check(process.versions.node.startsWith('22.') && isAbsolute(root), 'node-or-root');
  const dir = realpathSync(root), bytes = readFileSync(join(dir, 'package-lock.json'));
  check(createHash('sha256').update(bytes).digest('hex') === lock, 'lock');
  const packages: Record<string, { version: string }> = JSON.parse(bytes.toString()).packages;
  for (const [name, spec] of Object.entries(packages)) if (name) {
    const path = join(dir, name, 'package.json');
    check(realpathSync(path) === path && JSON.parse(readFileSync(path, 'utf8')).version === spec.version, 'dependency-version');
  }
  const load = createRequire(join(dir, 'node_modules/mineflayer/package.json'));
  for (const name of ['mineflayer','minecraft-protocol','minecraft-data','vec3','prismarine-registry'])
    check(load.resolve(name).startsWith(join(dir, 'node_modules', name) + '/'), 'resolution');
  const data = load('minecraft-data')('26.1');
  check(data.version.version === 775 && data.version.dataVersion === 4786 && data.entitiesByName.item.id === 71
    && data.entitiesByName.item.metadataKeys[8] === 'item' && data.blocksByName.air.defaultState === 0, 'protocol');
  return { api: load('mineflayer'), data };
}

type Session = { port: number; currentRevision(): string; body: ClientBridgeCapabilities; adapter: BodyAdapter; binding: Binding; ready(): boolean; moving(): boolean; budget(block?: string): number };
const sessions = new WeakMap<object, Session>();
type FirstBagReader = (() => BagRead | undefined) & {
  readonly terminal: () => boolean;
  readonly injuryReceipt: (expired: boolean) => symbol | undefined;
};
const readers = new WeakMap<Session, FirstBagReader>();
export function firstBagReader(body: object, adapter: object): FirstBagReader | undefined {
  const s = sessions.get(body);
  if (s && s.body === body && s.adapter === adapter && sessions.get(adapter) === s) return readers.get(s);
}
export function matchesMinecraftPort(body: object, port: number): boolean {
  const session = sessions.get(body);
  return !!session && session.body === body && session.port === port;
}
const ports = new WeakMap<object, Session>();
const commissionBodies = new WeakSet<object>();
export const isCommissionBody = (body:object):boolean => commissionBodies.has(body);
export function isCommissionPort(port:unknown,body:object,adapter:object):boolean {
  const s=port && typeof port==='object' ? ports.get(port) : undefined;
  return !!s && s.body===body && s.adapter===adapter && sessions.get(body)===s && sessions.get(adapter)===s;
}
const samples = new WeakMap<WorldObservation, { session: Session; slots: StackList; crafting: ReturnType<CraftingWindow['summary']>;
  vitals?: () => ReturnType<PlayerVitals['read']>; effectCount?: () => number | undefined }>();
export function approvedMinecraft(body?: object, adapter?: object) {
  const s = body && sessions.get(body);
  return !!s && (!adapter || s.body === body && s.adapter === adapter);
}
export const minecraftReady = (body: object) => sessions.get(body)?.ready() === true;
export const minecraftMoving = (body: object) => sessions.get(body)?.moving() === true;
export const minecraftBudget = (body: object, block?: string) => sessions.get(body)?.budget(block) ?? 0;
export function minecraftBinding(frame: WorldObservation, body?: BodyPort, context?: BodyContext): Binding | undefined {
  const s = samples.get(frame)?.session;
  if (!s || body && body !== s.adapter || context && bodyContextKey(context) !== s.binding.context
    || bodyContextKey(frame.context) !== s.binding.context || !s.ready()) return;
  return s.binding;
}
export function minecraftInventory(frame: WorldObservation) {
  return minecraftBinding(frame) && samples.get(frame)?.slots;
}
export function minecraftEffectCount(frame: WorldObservation): number | undefined {
  const sample = samples.get(frame);
  if (!sample?.effectCount || sample.session.currentRevision() !== frame.revision || !minecraftBinding(frame)) return;
  return sample.effectCount();
}
export function minecraftVitals(frame: WorldObservation): Readonly<{ health: 20; food: number }> | undefined {
  const sample = samples.get(frame);
  if (!sample?.vitals || sample.session.currentRevision() !== frame.revision) return;
  // Observe a lost entity or a diverged mirror even if the same change closes
  // the general readiness gate. Restoring defaults cannot revive that evidence.
  const value = sample.vitals();
  if (value && minecraftBinding(frame) && sample.session.currentRevision() === frame.revision) return value;
}
// A diagnostic of an original, still-current frame, not a WorldObservation
// craftInventory capability. Never re-read live slots into an earlier sample.
export function minecraftCrafting(frame: WorldObservation) {
  const sample = samples.get(frame);
  if (sample && minecraftBinding(frame) && sample.session.currentRevision() === frame.revision) return sample.crafting;
}
function frozenCells(cells: Map<string, ObservedCell>): ReadonlyMap<string, ObservedCell> {
  const view: ReadonlyMap<string, ObservedCell> = Object.freeze({
    size: cells.size, get: cells.get.bind(cells), has: cells.has.bind(cells), entries: cells.entries.bind(cells),
    keys: cells.keys.bind(cells), values: cells.values.bind(cells), [Symbol.iterator]: cells[Symbol.iterator].bind(cells),
    forEach(fn: Parameters<ReadonlyMap<string,ObservedCell>['forEach']>[0], arg?: unknown) { for (const [k,v] of cells) fn.call(arg,v,k,view); },
  });
  return view;
}

export async function connectMinecraft(settings: ReturnType<typeof requireCandidateSettings>, mode?:{kind:'commission';bind:(port:DirtOncePort)=>void}, bag?: true) {
  if (bag !== undefined) check(bag === true && mode === undefined && settings.maxDigs === 0 &&
    !('allowApproach' in settings) && settings.materials.length === 0, 'first-bag-settings');
  const { username, world, port } = settings;
  if (mode!==undefined) check(mode?.kind==='commission' && typeof mode.bind==='function' && settings.maxDigs===1
    && settings.materials.length===2 && settings.materials.includes('dirt') && settings.materials.includes('grass_block'),'commission-settings');
  check(Number.isInteger(port) && port >= 1024 && port <= 65535 && /^[a-zA-Z0-9_]{3,16}$/.test(username)
    && /^[a-zA-Z0-9_.-]{1,64}$/.test(world) && Number.isInteger(settings.maxDigs) && settings.maxDigs >= 0 && settings.maxDigs <= 16, 'settings');
  const { api, data } = loadCandidate(settings.root);
  const materials = new Set(settings.materials);
  check(!settings.maxDigs || materials.size > 0 && [...materials].every(b => data.blocksByName[b] && data.itemsByName[expectedDrop(b) ?? '']), 'invalid-material');
  let remaining = settings.maxDigs, sequence = 0, proof: DropEvidence | undefined, lastCommandId: string | undefined;
  const clock = new SystemClock(), context = Object.freeze({ serverProfileId: minecraftProfile, accountId: username,
    worldGenerationId: world, dimension: 'minecraft:overworld', connectionEpoch: randomUUID(), bodyEpoch: randomUUID() });
  const binding = Object.freeze({ context: bodyContextKey(context), observer: Object.freeze({}), id: randomUUID() });
  const inventory = new PlayerInventory(id => data.items[id]?.name);
  let vitals: PlayerVitals | undefined;
  let continuity: BagContinuity | undefined;
  const tools = mode && new CommissionInventory(id => data.items[id]?.name);
  let commission: Commission | undefined;
  const crafting = new CraftingWindow(id => data.items[id]?.name);
  const owner = new RuntimeOwnershipLock(join(settings.root, `.minecraft-${username.toLowerCase()}`));
  owner.acquire();
  const bot = (() => {
    try { return api.createBot({ version: '26.1', auth: 'offline', username, host: '127.0.0.1', port, plugins: { resource_pack: false },
      respawn: false, hideErrors: true, logErrors: false }); }
    catch { owner.release(); throw Error('candidate-connection-failed'); }
  })();
  let ended = false, invalid = false, spawned = false, positioned = false, identified = false, entity: number | undefined;
  let lastWire = -Infinity, revision = 0, worldRevision = 0;
  const invalidate = () => { invalid = true; continuity?.revoke(); commission?.port.revoke(); crafting.accept('end', undefined); };
  // Use only the protocol's two dig packets below: bot.dig would also predict air locally.
  const send = bot._client.write.bind(bot._client);
  bot._client.write = (name: string, p: unknown) => {
    // Mineflayer mirrors held_item_slot via setQuickBarSlot. Never permit an
    // independent outbound selection; the inbound packet is authoritative.
    if (tools && name==='held_item_slot') {
      if (tools.handIndex===undefined || (p as {slotId?:number})?.slotId!==tools.handIndex) invalidate();
      return;
    }
    if (['block_dig','use_item','use_entity','block_place','window_click','close_window','chat','chat_message','chat_command','set_creative_slot'].includes(name)) {
      invalidate(); return;
    }
    return send(name, p);
  };
  bot.on('end', () => { ended = true; invalidate(); owner.release(); });
  for (const key of ['error','death','respawn','kicked']) bot.on(key, invalidate);
  bot.on('forcedMove', () => { if (positioned) invalidate(); positioned = true; });
  bot.on('spawn', () => { if (spawned) invalidate(); spawned = true; });
  // Dynamic isolated package boundary. Never use bot.inventory for effect attribution.
  bot._client.on('packet', (p: any, { state, name }: { state: string; name: string }) => {
    if (invalid) return;
    try {
      check(!['add_resource_pack','resource_pack_send','transfer','respawn','start_configuration','open_window','open_horse_window','close_window','kick_disconnect',
        'set_cursor_item','set_player_inventory'].includes(name), 'session-change');
      if (state === 'login' && name === 'success') { check(!identified && p.username === username, 'identity'); identified = true; }
      // A new projection belongs exclusively to this authenticated connection.
      // Configuration may contain item tags before the first PLAY login. Do
      // not replay other pre-login packets or infer missing initial state.
      if (state === 'configuration' && identified && entity === undefined && name === 'tags') crafting.accept(name, p);
      if (state !== 'play') return;
      if (name === 'login') {
        check(entity === undefined && Number.isInteger(p.entityId) && p.worldState.name === context.dimension
          && p.worldState.gamemode === 'survival' && !p.isHardcore, 'world');
        entity = p.entityId;
        if (identified) vitals = new PlayerVitals(p.entityId, bot);
        if (identified && bag) continuity = new BagContinuity(p.entityId, bot);
      } else if (identified && entity !== undefined) crafting.accept(name, p);
      vitals?.packet(name, p, clock.now());
      if (name === 'window_items') inventory.reset(p);
      if (name === 'set_slot') inventory.update(p);
      continuity?.packet(name, p, clock.now(), lastWire);
      if (tools && identified && entity!==undefined) {
        tools.accept(name,p);
        if (!tools.valid) commission?.port.revoke();
      }
      if (proof) {
        check(name !== 'window_items', 'inventory-rebased');
        proof.accept(name, p, inventory.read()!);
      }
      if (['map_chunk','block_change','multi_block_change','unload_chunk'].includes(name)) worldRevision++;
      revision++; lastWire = clock.now();
    } catch { invalidate(); }
  });
  const connectionBase = () => !invalid && !ended && identified && spawned && positioned && entity !== undefined && bot.entity?.id === entity
    && bot.version === '26.1' && bot.protocolVersion === 775 && bot.game?.gameMode === 'survival' && bot.game.dimension === 'overworld'
    && !bot.currentWindow && !!inventory.read() && !bot.entity.isInWater && !bot.entity.isInLava
    && bot.food >= 12 && clock.now() - lastWire <= 2000 && worldRevision > 0;
  const connected = () => connectionBase() && bot.health === 20;
  const ready = () => {
    const ok = connected() && bot.entity.onGround === true;
    vitals?.checkObserved(clock.now());
    continuity?.observe(clock.now(), lastWire, ok || (bot.health === 19 && connectionBase() && bot.entity.onGround === true));
    return ok;
  };
  async function shutdown() {
    invalidate(); if (ended) return;
    const end = once(bot, 'end', { signal: AbortSignal.timeout(2000) });
    bot.quit('runtime-close'); await end;
  }
  let current: WorldObservation | undefined;
  let player: object | undefined;
  const offsets: number[][] = [];
  for (let x=-3;x<=3;x++) for (let y=-2;y<=3;y++) for (let z=-3;z<=3;z++) {
    if (x*x+z*z <= 10 && (x || z || y >= -1)) offsets.push([x,y,z]);
  }
  function sight(point: any, dy = 0.5) {
    const eye = bot.entity.position.offset(0,bot.entity.eyeHeight,0);
    const delta = point.offset(0.5,dy,0.5).minus(eye);
    return bot.world.raycast(eye, aimDirection(delta), delta.norm()+0.01);
  }
  function injuryGate() {
    if (!connectionBase() || bot.health !== 19 || bot.entity.onGround !== true) return false;
    const { position, velocity, effects } = bot.entity, feet = position.floored();
    if (position.y !== feet.y || ![velocity.x,velocity.y,velocity.z].every(Number.isFinite) ||
      Math.hypot(velocity.x,velocity.z) >= .025 || Math.abs(velocity.y) > .1 ||
      (effects !== undefined && (!effects || typeof effects !== 'object' || Array.isArray(effects) || Object.keys(effects).length))) return false;
    const below = feet.offset(0,-1,0), support = bot.blockAt(below,false);
    if (!support || support.boundingBox !== 'block' || support.shapes.length !== 1 ||
      support.shapes[0].join(',') !== '0,0,0,1,1,1' || !/^[a-z0-9_]+$/.test(support.name) ||
      /air|fire|magma|lava|water|cactus|campfire|powder_snow|berry_bush|wither_rose/.test(support.name)) return false;
    if (![feet,feet.offset(0,1,0)].every(p => bot.blockAt(p,false)?.name === 'air')) return false;
    return [0.5,0.99].some(dy => {
      const hit = sight(below,dy);
      return hit && samePoint(hit.position,below);
    });
  }
  function sample(): WorldObservation {
    const slots = inventory.read();check(ready() && slots, 'not-ready');
    const { position, velocity, yaw, pitch } = bot.entity, origin = position.floored();
    const cells = new Map<string, ObservedCell>();
    for (const [dx,dy,dz] of offsets) {
      const point = origin.offset(dx,dy,dz), raw = bot.blockAt(point,false);
      if (!raw) continue;
      const { x,y,z } = point, free = raw.name === 'air', solid = raw.boundingBox === 'block' && raw.shapes.length === 1 && raw.shapes[0].join(',') === '0,0,0,1,1,1';
      if (!solid && !free) continue;
      let ray = sight(point);
      if (solid && (!ray || !samePoint(ray.position,point))) ray = sight(point,0.99);
      if (free ? ray : !ray || !samePoint(ray.position, point)) continue;
      cells.set(`${x},${y},${z}`, Object.freeze({ pos: Object.freeze({ x,y,z }), block: raw.name, cell: free ? 'free' : 'blocked',
        shape: free ? 'air' : 'full_cube', revision: String(worldRevision) }));
    }
    check(cells.get(`${origin.x},${origin.y-1},${origin.z}`)?.cell === 'blocked', 'unsupported');
    const frame: WorldObservation = Object.freeze({ context, dimension: context.dimension, source: 'observed-server',
      poseEvidence: 'client-feedback', pose: Object.freeze({ x: position.x, y: position.y, z: position.z, yaw, pitch }),
      velocity: Object.freeze({ x: velocity.x, y: velocity.y, z: velocity.z }), supported: true, support: 'supported',
      freshness: 'current', gap: false, worldRevision: String(worldRevision), revision: String(revision), observedAt: clock.now(),
      threeDimensional: true, coordinateMapping: 'world-xyz', cells: frozenCells(cells), bindingGeneration: binding.id,
      inventoryEvidence: Object.freeze({ evidence: 'complete', count: quantity(slots) }), lastCommandId });
    const value = vitals?.read(frame.observedAt);
    player ??= bot.entity;
    samples.set(frame, { session, slots, crafting: crafting.summary(),
      ...(!mode && !settings.maxDigs && { effectCount: () => {
        const age = clock.now() - frame.observedAt;
        if (current !== frame || player !== bot.entity || !player || !(age >= 0 && age < 400)) return;
        return mirrorEffectCount(player);
      } }),
      ...(value && { vitals: () => vitals?.read(clock.now()) === value ? value : undefined }) });
    return current = frame;
  }
  const deny = (): never => { throw Error('candidate-operation-unavailable'); };
  function safe(walking = false) {
    if (!connected()) return false;
    const day = bot.time?.clocks?.overworld, pos = bot.entity.position, floor = pos.floored();
    if (mode) {
      const {velocity:v,effects}=bot.entity;
      if (!day || !Number.isFinite(day.rate) || !Number.isFinite(day.totalTicks) || day.totalTicks<0
        || !Number.isFinite(bot.food) || bot.food>20 || !bot.entities || !effects || typeof effects!=='object'
        || Array.isArray(effects) || Object.keys(effects).length || ![pos.x,pos.y,pos.z,v?.x,v?.y,v?.z].every(Number.isFinite)
        || (!walking && (Math.hypot(v.x,v.z)>=.025 || Math.abs(v.y)>.1))) return false;
    }
    return bot.time.doDaylightCycle && day?.rate > 0 && day.totalTicks % 24000 < 12500
      && (walking || ready() && Math.abs(pos.x-floor.x-0.5) < 0.19 && Math.abs(pos.z-floor.z-0.5) < 0.19 && pos.y === floor.y)
      && !Object.values<any>(bot.entities).some(e => {
        if (e?.id===entity) return false;
        const distance=e?.position?.distanceTo?.(pos);
        return distance<6 || (!!mode && !Number.isFinite(distance));
      });
  }
  function budget(block?: string) { return (!mode || commission?.budget(block)) && safe() && (!block || materials.has(block)) ? remaining : 0; }
  const mobile = settings.allowApproach === true && remaining > 0;
  let start: BlockPos | undefined, routeOwner: string | undefined, running: AbortController | undefined, routeUsed = false;
  function openRoute(a: BlockPos, b: BlockPos) {
    const base = bot.entity.position.floored();
    return [a,b].every(p => {
      const foot = base.offset(p.x-base.x,p.y-base.y,p.z-base.z);
      const below = bot.blockAt(foot.offset(0,-1,0),false);
      return footing(below?.name) && below.shapes.length === 1 && below.shapes[0].join(',') === '0,0,0,1,1,1'
        && [0,1,2].every(y => bot.blockAt(foot.offset(0,y,0),false)?.name === 'air')
        && (p.y === Math.max(a.y,b.y) || bot.blockAt(foot.offset(0,3,0),false)?.name === 'air');
    });
  }
  const submit: BodyAdapter['submit'] = async (plan, dispatch) => {
    check(mobile && !running && safe() && dispatch && plan.ownerToken && plan.leaseId && bodyContextKey(plan.context) === binding.context
      && current && current.revision === plan.observationRef && plan.observationRef === String(revision) && plan.worldRevision === String(worldRevision)
      && clock.now()-current.observedAt < 500 && (plan.intent.kind === 'walk' || plan.intent.kind === 'jump'), 'motion-gate');
    const from = bot.entity.position.floored(), to = Object.freeze({...plan.intent.toward}), cells = terrain(current), returning = !!start;
    const initial=pointOf(bot.entity.position);
    const move=commission?.beginMove(from,to,plan.ownerToken,plan.leaseId);
    if (mode) check(move && stableTerrain(move.plan,move.dug) && visibleTarget(current,move.plan,move.dug),'commission-path');
    check(clearPath(from,to,cells) && openRoute(from,to), 'path-not-clear');
    if (start) check(routeOwner === plan.ownerToken && samePoint(start,to),'return-only');
    else check(!routeUsed && remaining && [...materials].some(material => {
      const next = approach(from,material,cells); return next && samePoint(next,to);
    }), 'route-not-approved');
    const active = new AbortController(); running = active; routeOwner = plan.ownerToken;
    const guard = (beforeFirstKey=false) => {
      check(safe(!move || !beforeFirstKey) && (!move || !beforeFirstKey || samePoint(initial,bot.entity.position)) && openRoute(from,to)
        && (!move || stableTerrain(move.plan,move.dug)), 'route-revoked');
      move?.guard();
      check(!active.signal.aborted && clock.now()<plan.deadline,'route-revoked');
    };
    try {
      guard(true); dispatch(); routeUsed = true;
      await walkCell(bot,{...plan,intent:{...plan.intent,toward:to}},from,guard);
      check(safe() && revision > Number(plan.observationRef),'motion-unsettled');
      move?.landed();
      start = returning ? undefined : { x:from.x, y:from.y, z:from.z };
      lastCommandId = plan.commandId;
      return { accepted:true, commandId:plan.commandId, observedRevision:String(revision) };
    } catch (error) { invalidate(); bot.clearControlStates(); bot.quit('motion-interrupted'); throw error; }
    finally { running = undefined; }
  };
  function choose(block: string, finishing = false, exact?:BlockPos) {
    if (finishing ? !safe() : !budget(block)) return;
    const frame = adapter.peek!(), pos = bot.entity.position, eye = pos.offset(0,bot.entity.eyeHeight,0), root = pos.floored();
    if (start && !openRoute(root, start)) return;
    const choices = [...frame.cells.values()].filter(c => c.block === block && (!exact || samePoint(c.pos,exact)) && (!start || c.pos.x !== start.x || c.pos.z !== start.z) && adjacentExposure(root, c.pos, p => {
      const at = (dy: number) => frame.cells.get(`${p.x},${p.y+dy},${p.z}`);
      return at(0)?.cell === 'free' && at(1)?.cell === 'free' && at(-1)?.shape === 'full_cube';
    })).map(c => {
      const point = root.offset(c.pos.x-root.x,c.pos.y-root.y,c.pos.z-root.z);
      const delta = point.offset(0.5,0.5,0.5).minus(eye), distance = delta.norm();
      const hit = sight(point), below = bot.blockAt(point.offset(0,-1,0),false);
      const reachable = hit && Number.isInteger(hit.face) && samePoint(hit.position,point) && hit.name === block
        && bot.canDigBlock(hit) && Math.max(Math.abs(point.x+0.5-pos.x), Math.abs(point.z+0.5-pos.z)) <= 1.15
        && bot.blockAt(point.offset(0,1,0),false)?.name === 'air'
        && below?.boundingBox === 'block' && /^(dirt|grass_block|stone|andesite|granite|diorite|[a-z_]+_log)$/.test(below.name)
        && [[1,0],[-1,0],[0,1],[0,-1]].every(([x,z]) => {
          const neighbor = bot.blockAt(point.offset(x,0,z),false);
          return neighbor && !/water|lava|fire|torch|ladder|cactus/.test(neighbor.name);
        });
      return { block, distance, reachable: !!reachable, point, face: hit?.face, hit };
    });
    return selectTarget(choices, block, inventory.read()!);
  }
  const pointOf=({x,y,z}:BlockPos)=>Object.freeze({x,y,z});
  const cellKey=({x,y,z}:BlockPos)=>`${x},${y},${z}`;
  let terrainSeal:string|undefined;
  function visibleTarget(frame:WorldObservation,p:Readonly<CommissionPlan>,dug=false) {
    const target=frame.cells.get(cellKey(p.target));
    return target?.block===(dug?'air':p.block) && target.cell===(dug?'free':'blocked');
  }
  // Raw neighborhood reads are safety vetoes only. A target or route can only
  // be proposed from the observed, ray-limited projection above.
  function seal(p:Readonly<CommissionPlan>,dug=false) {
    const {from,stand,target}=p;
    if (![from,stand,target].every(c=>[c.x,c.y,c.z].every(Number.isSafeInteger))
      || [from,stand].some(c=>target.x===c.x && target.z===c.z) || !openRoute(from,stand)
      || Object.keys(bot.entity.effects??{}).length) return;
    const root=bot.entity.position.floored();
    const read=(p:BlockPos,x=0,y=0,z=0)=>bot.blockAt(root.offset(p.x-root.x+x,p.y-root.y+y,p.z-root.z+z),false);
    const full=(b:any)=>b?.boundingBox==='block' && b.shapes?.length===1 && b.shapes[0].join(',')==='0,0,0,1,1,1';
    const hit=read(target),below=read(target,0,-1);
    if ((dug ? hit?.name!=='air' : hit?.name!==p.block || !full(hit) || hit.diggable!==true) || read(target,0,1)?.name!=='air'
      || !full(below) || !footing(below.name)) return;
    const around=[[1,0],[-1,0],[0,1],[0,-1]].map(([x,z])=>read(target,x,0,z));
    if (around.some(b=>b?.name!=='air' && !(full(b) && (footing(b.name)||b.name==='crafting_table'||b.name==='furnace')))) return;
    return JSON.stringify([read(from,0,-1),read(stand,0,-1),below,...around].map(b=>[b.name,b.stateId]));
  }
  function stableTerrain(p:Readonly<CommissionPlan>,dug=false) {
    return !!terrainSeal && seal(p,dug)===terrainSeal;
  }
  function reachableFromStand(p:Readonly<CommissionPlan>) {
    // The approved stand is centered; the actual post-walk ray must still
    // independently hit the very same block from the final eye position.
    const {stand,target}=p, pos=bot.entity.position;
    const eye=pos.offset(stand.x+.5-pos.x,stand.y+bot.entity.eyeHeight-pos.y,stand.z+.5-pos.z);
    const delta=pos.offset(target.x+.5-pos.x,target.y+.5-pos.y,target.z+.5-pos.z).minus(eye);
    const hit=bot.world.raycast(eye,aimDirection(delta),delta.norm()+.01);
    return hit?.name===p.block && hit.diggable===true && samePoint(hit.position,target)
      && Number.isInteger(hit.face) && hit.face>=0 && hit.face<=5 && delta.norm()<=5.1;
  }
  function preview() {
    if (!safe() || !remaining || !tools?.freeze()) return;
    const frame=sample(),from=pointOf(bot.entity.position.floored());
    const dirtBefore=quantity(inventory.read()!,'dirt');
    for (const step of mobile?[false,true]:[false]) for (const block of ['dirt','grass_block'] as const) {
      const next=step?approachTarget(from,block,terrain(frame)):undefined;
      const target=step?next?.target:choose(block,true)?.point;
      if (!target) continue;
      const p=Object.freeze({block,target:pointOf(target),from,stand:pointOf(next?.stand??from),dirtBefore});
      if (!visibleTarget(frame,p) || !reachableFromStand(p)) continue;
      terrainSeal=seal(p);
      if (terrainSeal) return p;
    }
  }
  function revalidate(p:Readonly<CommissionPlan>) {
    if (!safe() || !remaining || !stableTerrain(p) || !samePoint(bot.entity.position.floored(),p.from)) return false;
    const frame=sample();
    if (!visibleTarget(frame,p) || !reachableFromStand(p) || quantity(inventory.read()!,'dirt')!==p.dirtBefore) return false;
    if (samePoint(p.from,p.stand)) return !!choose(p.block,true,p.target);
    const next=approachTarget(p.from,p.block,terrain(frame));
    return !!next && samePoint(next.stand,p.stand) && samePoint(next.target,p.target);
  }
  const harvest: Pick<BodyAdapter,'findBlock'|'digBlock'> = {
    async findBlock(block) {
      const exact=commission?.lookup(block);
      if (mode && !exact) return;
      const point = choose(block,false,exact)?.point;
      if (point) return { x: point.x, y: point.y, z: point.z };
    },
    async digBlock(spot, block, options) {
      const grant=commission?.beginDig(bot.entity.position.floored(),spot,block);
      if (mode) check(grant && remaining===1 && stableTerrain(grant.plan),'commission-dig');
      const hit = choose(block,!!grant,grant?.plan.target), slots = inventory.read(), item = expectedDrop(block);
      check(hit && samePoint(hit.point, spot) && item && slots && options?.beforeDispatch && options.beforeFinish && options.commandId && !proof, 'target-not-authorized');
      check(slots.length < 36 || slots.some(s => s.item === item && s.count < 64), 'inventory-full');
      const origin = bot.entity.position.clone();
      const duration = (tools ? hit.hit.digTime(tools.toolId,false,false,false,[],{}) : bot.digTime(hit.hit)) + 150;
      const signal = grant && options.signal ? AbortSignal.any([grant.signal,options.signal]) : grant?.signal ?? options.signal;
      const deadline = Math.min(options.deadline ?? Infinity, clock.now()+7000);
      check(duration > 0 && duration < 5000 && clock.now()+duration < deadline && !signal?.aborted, 'unsafe-duration');
      const packet = (status: number) => send('block_dig', { status, location: hit.point, face: hit.face, sequence: ++sequence });
      options.beforeDispatch();
      if (grant) {
        check(!signal?.aborted && clock.now()+duration<deadline && stableTerrain(grant.plan) && samePoint(origin,bot.entity.position)
          && choose(block,true,grant.plan.target)?.face===hit.face,'commission-start');
        grant.start();
        check(!signal?.aborted && clock.now()+duration<deadline,'commission-start-expired');
      }
      remaining--; lastCommandId = undefined;
      try {
        packet(0);
        await delay(duration, undefined, { signal });
        const live = safe() && !signal?.aborted && clock.now() < deadline;
        const currentHit = choose(block, true,grant?.plan.target);
        check(live && currentHit && samePoint(hit.point,currentHit.point) && hit.face === currentHit.face && samePoint(origin,bot.entity.position)
          && JSON.stringify(slots) === JSON.stringify(inventory.read()), 'unsafe-finish');
        options.beforeFinish();
        if (grant) {
          check(!signal?.aborted && clock.now()<deadline && stableTerrain(grant.plan) && samePoint(origin,bot.entity.position)
            && choose(block,true,grant.plan.target)?.face===hit.face,'commission-finish');
        }
        proof = new DropEvidence(grant?.plan.target??spot, entity!, data.itemsByName[item].id, item, slots);
        if (grant) {
          grant.finish();
          check(!signal?.aborted && clock.now()<deadline,'commission-finish-expired');
          tools!.finish();
        }
        packet(2);
        while (!proof.complete(inventory.read()!)) {
          check(ready() && clock.now() < deadline, 'effect-unconfirmed');
          await delay(25, undefined, { signal });
        }
        check(ready() && !signal?.aborted && clock.now() < deadline, 'effect-expired');
        if (grant) {
          check(tools?.collected && stableTerrain(grant.plan,true) && safe() && samePoint(origin,bot.entity.position),'commission-effect');
          grant.collected();
        }
        lastCommandId = options.commandId;
        return { accepted: true, commandId: options.commandId, collected: 1, items: [item] };
      } catch (error) { invalidate(); bot.quit('uncertain-effect'); throw error; }
      finally { proof = undefined; }
    },
  };
  const adapter: BodyAdapter = Object.freeze({ context, source: 'observed-server', clock,
    capabilities: Object.freeze({ threeDimensional: true, walk: false, turn: false, stop: false, jump: 'none', jumpMaxRise: 0, stepUp: false, controlledDrop: false }),
    async observe(options?: { signal?: AbortSignal }) { options?.signal?.throwIfAborted(); return sample(); },
    peek() { return current && current.revision === String(revision) && clock.now() - current.observedAt < 400 && ready() ? current : sample(); },
    reportsMotionDispatch: mobile, submit: mobile ? submit : deny,
    release: async (ownerToken: string) => { if (running && ownerToken === routeOwner) { running.abort(); bot.clearControlStates(); } },
    ...(remaining ? harvest : {}) });
  const body: ClientBridgeCapabilities & { shutdown(): Promise<void> } = {
    context, size: 0, get position() { const { x,z } = sample().pose; return { x: Math.floor(x), y: Math.floor(z) }; },
    get inventory() { const slots = inventory.read(); check(ready() && slots, 'no-inventory'); return quantity(slots); },
    snapshot(gap = false) { const frame = sample(); return { context, revision: frame.revision,
      position: this.position, inventory: this.inventory, cells: {}, ui: 'gameplay', source: 'observed-server', fields: {}, freshness: 'current', gap }; },
    cell: () => 'unknown', walk: deny, place: deny, setUi: deny, shutdown,
  };
  const session: Session = { port, body, adapter, binding, ready, currentRevision: () => String(revision), moving: () => !!running && !running.signal.aborted && connected(), budget };
  try {
    const limit = clock.now() + 12000;
    while (!ready()) { check(!invalid && clock.now() < limit, 'join-failed'); await delay(50); }
    sample(); sessions.set(body, session); sessions.set(adapter, session);
    if (bag && continuity) {
      const projection = continuity;
      const read = () => {
        try {
          const normal = ready();
          const atRevision = revision;
          return projection.read(() => clock.now(), lastWire, String(atRevision), inventory.read(), normal,
            () => injuryGate() && atRevision === revision);
        } catch { return projection.revoke(); }
      };
      // A temporary unknown observation is not proof of terminal loss.
      readers.set(session, Object.freeze(Object.assign(read, {
        terminal: () => invalid || ended,
        injuryReceipt: (expired: boolean) => projection.injuryReceipt(expired),
      })));
    }
    if (mode) {
      commission=new Commission({
        matches:(b,a)=>b===body && a===adapter && sessions.get(b)===session && sessions.get(a)===session,
        valid:()=>!!tools?.valid && connected(),preview,ready:revalidate,
        stop:()=>{if(running){running.abort();bot.clearControlStates()}},
      });
      commissionBodies.add(body);commissionBodies.add(adapter);
      ports.set(commission.port,session);mode.bind(commission.port);
    }
    return { body, bodyAdapter: adapter, clock, inputsEnabled: remaining > 0 };
  } catch (error) { await shutdown(); throw error; }
}
