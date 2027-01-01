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
import { DropEvidence, expectedDrop, samePoint, selectTarget, adjacentExposure, aimDirection } from './harvest.js';
import { approach, clearPath, terrain, walkCell, footing } from './step.js';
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

type Session = { currentRevision(): string; body: ClientBridgeCapabilities; adapter: BodyAdapter; binding: Binding; ready(): boolean; moving(): boolean; budget(block?: string): number };
const sessions = new WeakMap<object, Session>();
const samples = new WeakMap<WorldObservation, { session: Session; slots: StackList; crafting: ReturnType<CraftingWindow['summary']> }>();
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

export async function connectMinecraft(settings: ReturnType<typeof requireCandidateSettings>) {
  const { username, world, port } = settings;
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
  const invalidate = () => { invalid = true; crafting.accept('end', undefined); };
  // Use only the protocol's two dig packets below: bot.dig would also predict air locally.
  const send = bot._client.write.bind(bot._client);
  bot._client.write = (name: string, p: unknown) => {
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
      } else if (identified && entity !== undefined) crafting.accept(name, p);
      if (name === 'window_items') inventory.reset(p);
      if (name === 'set_slot') inventory.update(p);
      if (proof) {
        check(name !== 'window_items', 'inventory-rebased');
        proof.accept(name, p, inventory.read()!);
      }
      if (['map_chunk','block_change','multi_block_change','unload_chunk'].includes(name)) worldRevision++;
      revision++; lastWire = clock.now();
    } catch { invalidate(); }
  });
  const connected = () => !invalid && !ended && identified && spawned && positioned && entity !== undefined && bot.entity?.id === entity
    && bot.version === '26.1' && bot.protocolVersion === 775 && bot.game?.gameMode === 'survival' && bot.game.dimension === 'overworld'
    && !bot.currentWindow && !!inventory.read() && !bot.entity.isInWater && !bot.entity.isInLava
    && bot.food >= 12 && bot.health === 20 && clock.now() - lastWire <= 2000 && worldRevision > 0;
  const ready = () => connected() && bot.entity.onGround === true;
  async function shutdown() {
    invalidate(); if (ended) return;
    const end = once(bot, 'end', { signal: AbortSignal.timeout(2000) });
    bot.quit('runtime-close'); await end;
  }
  let current: WorldObservation | undefined;
  const offsets: number[][] = [];
  for (let x=-3;x<=3;x++) for (let y=-2;y<=3;y++) for (let z=-3;z<=3;z++) {
    if (x*x+z*z <= 10 && (x || z || y >= -1)) offsets.push([x,y,z]);
  }
  function sight(point: any, dy = 0.5) {
    const eye = bot.entity.position.offset(0,bot.entity.eyeHeight,0);
    const delta = point.offset(0.5,dy,0.5).minus(eye);
    return bot.world.raycast(eye, aimDirection(delta), delta.norm()+0.01);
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
    samples.set(frame, { session, slots, crafting: crafting.summary() }); return current = frame;
  }
  const deny = (): never => { throw Error('candidate-operation-unavailable'); };
  function safe(walking = false) {
    if (!connected()) return false;
    const day = bot.time?.clocks?.overworld, pos = bot.entity.position, floor = pos.floored();
    return bot.time.doDaylightCycle && day?.rate > 0 && day.totalTicks % 24000 < 12500
      && (walking || ready() && Math.abs(pos.x-floor.x-0.5) < 0.19 && Math.abs(pos.z-floor.z-0.5) < 0.19 && pos.y === floor.y)
      && !Object.values<any>(bot.entities).some(e => e.id !== entity && e.position.distanceTo(pos) < 6);
  }
  function budget(block?: string) { return safe() && (!block || materials.has(block)) ? remaining : 0; }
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
    const from = bot.entity.position.floored(), to = plan.intent.toward, cells = terrain(current), returning = !!start;
    check(clearPath(from,to,cells) && openRoute(from,to), 'path-not-clear');
    if (start) check(routeOwner === plan.ownerToken && samePoint(start,to),'return-only');
    else check(!routeUsed && remaining && [...materials].some(material => {
      const next = approach(from,material,cells); return next && samePoint(next,to);
    }), 'route-not-approved');
    const active = new AbortController(); running = active; routeOwner = plan.ownerToken;
    const guard = () => check(!active.signal.aborted && clock.now() < plan.deadline && safe(true) && openRoute(from,to), 'route-revoked');
    try {
      guard(); dispatch(); routeUsed = true;
      await walkCell(bot,plan,from,guard);
      check(safe() && revision > Number(plan.observationRef),'motion-unsettled');
      start = returning ? undefined : { x:from.x, y:from.y, z:from.z };
      lastCommandId = plan.commandId;
      return { accepted:true, commandId:plan.commandId, observedRevision:String(revision) };
    } catch (error) { invalidate(); bot.clearControlStates(); bot.quit('motion-interrupted'); throw error; }
    finally { running = undefined; }
  };
  function choose(block: string, finishing = false) {
    if (finishing ? !safe() : !budget(block)) return;
    const frame = adapter.peek!(), pos = bot.entity.position, eye = pos.offset(0,bot.entity.eyeHeight,0), root = pos.floored();
    if (start && !openRoute(root, start)) return;
    const choices = [...frame.cells.values()].filter(c => c.block === block && (!start || c.pos.x !== start.x || c.pos.z !== start.z) && adjacentExposure(root, c.pos, p => {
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
  const harvest: Pick<BodyAdapter,'findBlock'|'digBlock'> = {
    async findBlock(block) {
      const point = choose(block)?.point;
      if (point) return { x: point.x, y: point.y, z: point.z };
    },
    async digBlock(spot, block, options) {
      const hit = choose(block), slots = inventory.read(), item = expectedDrop(block);
      check(hit && samePoint(hit.point, spot) && item && slots && options?.beforeDispatch && options.beforeFinish && options.commandId && !proof, 'target-not-authorized');
      check(slots.length < 36 || slots.some(s => s.item === item && s.count < 64), 'inventory-full');
      const origin = bot.entity.position.clone();
      const duration = bot.digTime(hit.hit) + 150;
      const signal = options.signal, deadline = Math.min(options.deadline ?? Infinity, clock.now()+7000);
      check(duration > 0 && duration < 5000 && clock.now()+duration < deadline && !signal?.aborted, 'unsafe-duration');
      const packet = (status: number) => send('block_dig', { status, location: hit.point, face: hit.face, sequence: ++sequence });
      options.beforeDispatch();
      remaining--; lastCommandId = undefined;
      try {
        packet(0);
        await delay(duration, undefined, { signal });
        const live = safe() && !signal?.aborted && clock.now() < deadline;
        const currentHit = choose(block, true);
        check(live && currentHit && samePoint(hit.point,currentHit.point) && hit.face === currentHit.face && samePoint(origin,bot.entity.position)
          && JSON.stringify(slots) === JSON.stringify(inventory.read()), 'unsafe-finish');
        options.beforeFinish();
        proof = new DropEvidence(spot, entity!, data.itemsByName[item].id, item, slots);
        packet(2);
        while (!proof.complete(inventory.read()!)) {
          check(ready() && clock.now() < deadline, 'effect-unconfirmed');
          await delay(25, undefined, { signal });
        }
        check(ready() && !signal?.aborted && clock.now() < deadline, 'effect-expired');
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
  const session: Session = { body, adapter, binding, ready, currentRevision: () => String(revision), moving: () => !!running && !running.signal.aborted && connected(), budget };
  try {
    const limit = clock.now() + 12000;
    while (!ready()) { check(!invalid && clock.now() < limit, 'join-failed'); await delay(50); }
    sample(); sessions.set(body, session); sessions.set(adapter, session);
    return { body, bodyAdapter: adapter, clock, inputsEnabled: remaining > 0 };
  } catch (error) { await shutdown(); throw error; }
}
