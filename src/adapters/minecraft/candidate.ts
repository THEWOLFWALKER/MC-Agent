import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import type { ProfileConfig } from '../../config/profile.js';
import type { ClientBridgeCapabilities } from '../../bridge/capabilities.js';
import { SystemClock, type BodyContext } from '../../contracts/index.js';
import { bodyContextKey } from '../../contracts/context.js';
import { RuntimeOwnershipLock } from '../../execution/ownership.js';
import type { BodyAdapter, BodyPort, ObservedCell, WorldObservation } from '../../motor/contracts.js';
import type { Binding } from '../../motor/observation-authority.js';
import { PlayerInventory, quantity, requireFact as check, type StackList } from './inventory.js';

export const minecraftProfile = 'minecraft-26.1-candidate';
export function requireCandidateSettings(config?: ProfileConfig) {
  check(config?.profile === minecraftProfile && config.allowMinecraftUpstream === true && config.targetHost === '127.0.0.1'
    && config.targetPort && config.targetPort >= 1024 && config.candidate && isAbsolute(config.candidate.root)
    && Object.keys(config).every(k => ['candidate','profile','targetHost','targetPort','allowMinecraftUpstream','allowModelNetwork'].includes(k)), 'configuration');
  const { root, username, world, materials, maxDigs = 0 } = config.candidate;
  check(!maxDigs || materials?.length, 'materials-required');
  return { root, username, world, maxDigs, materials: materials ?? [], port: config.targetPort };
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

type Session = { body: ClientBridgeCapabilities; adapter: BodyAdapter; binding: Binding; ready(): boolean };
const sessions = new WeakMap<object, Session>();
const samples = new WeakMap<WorldObservation, { session: Session; slots: StackList }>();
export function approvedMinecraft(body?: object, adapter?: object) {
  const s = body && sessions.get(body);
  return !!s && (!adapter || s.body === body && s.adapter === adapter);
}
export const minecraftReady = (body: object) => sessions.get(body)?.ready() === true;
export function minecraftBinding(frame: WorldObservation, body?: BodyPort, context?: BodyContext): Binding | undefined {
  const s = samples.get(frame)?.session;
  if (!s || body && body !== s.adapter || context && bodyContextKey(context) !== s.binding.context
    || bodyContextKey(frame.context) !== s.binding.context || !s.ready()) return;
  return s.binding;
}
export function minecraftInventory(frame: WorldObservation) {
  return minecraftBinding(frame) && samples.get(frame)?.slots;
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
    && /^[a-zA-Z0-9_.-]{1,64}$/.test(world) && settings.maxDigs === 0, 'read-only');
  const { api, data } = loadCandidate(settings.root);
  const clock = new SystemClock(), context = Object.freeze({ serverProfileId: minecraftProfile, accountId: username,
    worldGenerationId: world, dimension: 'minecraft:overworld', connectionEpoch: randomUUID(), bodyEpoch: randomUUID() });
  const binding = Object.freeze({ context: bodyContextKey(context), observer: Object.freeze({}), id: randomUUID() });
  const inventory = new PlayerInventory(id => data.items[id]?.name);
  const owner = new RuntimeOwnershipLock(join(settings.root, `.minecraft-${username.toLowerCase()}`));
  owner.acquire();
  const bot = (() => {
    try { return api.createBot({ version: '26.1', auth: 'offline', username, host: '127.0.0.1', port, plugins: { resource_pack: false },
      respawn: false, hideErrors: true, logErrors: false }); }
    catch { owner.release(); throw Error('candidate-connection-failed'); }
  })();
  let ended = false, invalid = false, spawned = false, positioned = false, identified = false, entity: number | undefined;
  let lastWire = -Infinity, revision = 0, worldRevision = 0;
  const invalidate = () => { invalid = true; };
  bot.on('end', () => { ended = true; invalidate(); owner.release(); });
  for (const key of ['error','death','respawn','kicked']) bot.on(key, invalidate);
  bot.on('forcedMove', () => { if (positioned) invalidate(); positioned = true; });
  bot.on('spawn', () => { if (spawned) invalidate(); spawned = true; });
  // Dynamic isolated package boundary. Never use bot.inventory for effect attribution.
  bot._client.on('packet', (p: any, { state, name }: { state: string; name: string }) => {
    if (invalid) return;
    try {
      check(!['add_resource_pack','resource_pack_send','transfer','respawn','start_configuration','open_window','close_window',
        'set_cursor_item','set_player_inventory'].includes(name), 'session-change');
      if (state === 'login' && name === 'success') { check(!identified && p.username === username, 'identity'); identified = true; }
      if (state !== 'play') return;
      if (name === 'login') {
        check(entity === undefined && Number.isInteger(p.entityId) && p.worldState.name === context.dimension
          && p.worldState.gamemode === 'survival' && !p.isHardcore, 'world');
        entity = p.entityId;
      }
      if (name === 'window_items') inventory.reset(p);
      if (name === 'set_slot') inventory.update(p);
      if (['map_chunk','block_change','multi_block_change','unload_chunk'].includes(name)) worldRevision++;
      revision++; lastWire = clock.now();
    } catch { invalidate(); }
  });
  const ready = () => !invalid && !ended && identified && spawned && positioned && entity !== undefined && bot.entity?.id === entity
    && bot.version === '26.1' && bot.protocolVersion === 775 && bot.game?.gameMode === 'survival' && bot.game.dimension === 'overworld'
    && !bot.currentWindow && !!inventory.read() && bot.entity.onGround === true && !bot.entity.isInWater && !bot.entity.isInLava
    && bot.food >= 12 && bot.health === 20 && clock.now() - lastWire <= 2000 && worldRevision > 0;
  async function shutdown() {
    invalidate(); if (ended) return;
    const end = once(bot, 'end', { signal: AbortSignal.timeout(2000) });
    bot.quit('runtime-close'); await end;
  }
  let current: WorldObservation | undefined;
  function sample(): WorldObservation {
    const slots = inventory.read();check(ready() && slots, 'not-ready');
    const { position, velocity, yaw, pitch } = bot.entity, origin = position.floored();
    const cells = new Map<string, ObservedCell>();
    for (const [dx,dy,dz] of [[0,-1,0],[0,0,0],[0,1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[1,-1,0],[-1,-1,0],[0,-1,1],[0,-1,-1]]) {
      const point = origin.offset(dx,dy,dz), raw = bot.blockAt(point,false);
      if (!raw || dy < 0 && (dx || dz) && bot.blockAt(point.offset(0,1,0),false)?.boundingBox !== 'empty') continue;
      const { x,y,z } = point, free = raw.name === 'air', solid = raw.boundingBox === 'block' && raw.shapes.length === 1 && raw.shapes[0].join(',') === '0,0,0,1,1,1';
      if (!solid && !free) continue;
      cells.set(`${x},${y},${z}`, Object.freeze({ pos: Object.freeze({ x,y,z }), block: raw.name, cell: free ? 'free' : 'blocked',
        shape: free ? 'air' : 'full_cube', revision: String(worldRevision) }));
    }
    check(cells.get(`${origin.x},${origin.y-1},${origin.z}`)?.cell === 'blocked', 'unsupported');
    const frame: WorldObservation = Object.freeze({ context, dimension: context.dimension, source: 'observed-server',
      poseEvidence: 'client-feedback', pose: Object.freeze({ x: position.x, y: position.y, z: position.z, yaw, pitch }),
      velocity: Object.freeze({ x: velocity.x, y: velocity.y, z: velocity.z }), supported: true, support: 'supported',
      freshness: 'current', gap: false, worldRevision: String(worldRevision), revision: String(revision), observedAt: clock.now(),
      threeDimensional: true, coordinateMapping: 'world-xyz', cells: frozenCells(cells), bindingGeneration: binding.id,
      inventoryEvidence: Object.freeze({ evidence: 'complete', count: quantity(slots) }) });
    samples.set(frame, { session, slots }); return current = frame;
  }
  const deny = (): never => { throw Error('candidate-operation-unavailable'); };
  const adapter: BodyAdapter = Object.freeze({ context, source: 'observed-server', clock,
    capabilities: Object.freeze({ threeDimensional: true, walk: false, turn: false, stop: false, jump: 'none', jumpMaxRise: 0, stepUp: false, controlledDrop: false }),
    async observe(options?: { signal?: AbortSignal }) { options?.signal?.throwIfAborted(); return sample(); },
    peek() { return current && current.revision === String(revision) && clock.now() - current.observedAt < 400 && ready() ? current : sample(); },
    submit: deny, release: async () => {} });
  const body: ClientBridgeCapabilities & { shutdown(): Promise<void> } = {
    context, size: 0, get position() { const { x,z } = sample().pose; return { x: Math.floor(x), y: Math.floor(z) }; },
    get inventory() { const slots = inventory.read(); check(ready() && slots, 'no-inventory'); return quantity(slots); },
    snapshot(gap = false) { const frame = sample(); return { context, revision: frame.revision,
      position: this.position, inventory: this.inventory, cells: {}, ui: 'gameplay', source: 'observed-server', fields: {}, freshness: 'current', gap }; },
    cell: () => 'unknown', walk: deny, place: deny, setUi: deny, shutdown,
  };
  const session: Session = { body, adapter, binding, ready };
  try {
    const limit = clock.now() + 12000;
    while (!ready()) { check(!invalid && clock.now() < limit, 'join-failed'); await delay(50); }
    sample(); sessions.set(body, session); sessions.set(adapter, session);
    return { body, bodyAdapter: adapter, clock, inputsEnabled: false };
  } catch (error) { await shutdown(); throw error; }
}
