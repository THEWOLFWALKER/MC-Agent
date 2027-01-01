// Historical field implementation, NOT a live entry. Both one-shot permissions
// are spent. The private launcher was not retained here; no export or invocation.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { inspect, settings } from './candidate.mjs';
import { capture, settled } from './wire.mjs';
import { readServer, redSand } from './observer.mjs';

const check = (v, message) => { if (!v) throw new Error(message); };
const heights = [86, 85, 83, 81, 80, 79, 78, 77, 76, 75, 73, 72, 72, 72, 71];
const ground = x => heights[x + 10];
const row = -5;
const controls = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
async function field({ root, observer, attempt, reserve, log }) {
  check([1, 2].includes(attempt) && typeof reserve === 'function' && typeof log === 'function', 'no-reservation');
  const { api, Vec3 } = await inspect(root);
  const before = attempt - 1;
  const xyz = attempt === 1 ? [1, 72, -4] : [3, 71, -5];
  const target = new Vec3(...xyz);
  const wire = capture(target, { block: 'red_sand', before });
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  const bot = api.createBot({ ...settings, host: '127.0.0.1', port: 35571 });
  const deadline = setTimeout(cancel, 70000);
  let ready = false, positioned = false, identified = false, ended = false, closing = false, issued = false;
  const release = () => { bot.clearControlStates?.(); bot.stopDigging?.(); };
  signal.addEventListener('abort', release, { once: true });
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  bot.on('end', () => { ended = true; if (!closing) cancel(); });
  for (const event of ['error', 'death', 'respawn', 'kicked', 'windowOpen']) bot.on(event, cancel);
  bot.on('spawn', () => { if (ready) cancel(); ready = true; });
  bot.on('forcedMove', () => { if (positioned) cancel(); positioned = true; });
  bot._client.on('packet', (p, meta) => {
    if (['transfer', 'add_resource_pack', 'resource_pack_send'].includes(meta.name)) cancel();
    if (meta.state === 'login' && meta.name === 'success') {
      if (identified || p.username !== settings.username) cancel();
      identified = true;
    }
    if (meta.state !== 'play') return;
    try {
      wire.receive(meta.name, p);
      if (issued && ['spawn_entity', 'collect', 'set_slot', 'set_player_inventory', 'block_change', 'entity_metadata'].includes(meta.name)) {
        if (meta.name === 'collect' || (p.location && target.equals(p.location)) || p.type === 71 || p.metadata?.some(m => m.key === 8 && m.type === 'item_stack') || p.slot !== undefined || p.slotId !== undefined) {
          const stack = p.item ?? p.contents ?? p.metadata?.find(m => m.type === 'item_stack')?.value;
          log({ packet: meta.name, entity: p.entityId, collector: p.collectorEntityId, drop: p.collectedEntityId, picked: p.pickupItemCount,
            state: p.type, xyz: p.x == null ? undefined : [p.x,p.y,p.z], item: stack?.itemId, count: stack?.itemCount, slot: p.slot ?? p.slotId });
        }
      }
      if (wire.summary().invalid) cancel();
    } catch { cancel(); }
  });
  const sleep = ms => wait(ms, null, { signal });
  const clear = () => !bot.targetDigBlock && controls.every(k => !bot.getControlState(k));
  const position = () => bot.entity.position;
  const block = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false)?.name;
  function guard() {
    signal.throwIfAborted();
    check(identified && positioned && ready && wire.ready && wire.player === bot.entity.id && bot._client.username === settings.username, 'identity');
    check(bot.version === '26.1' && bot.protocolVersion === 775 && bot.game.dimension === 'overworld' && bot.game.gameMode === 'survival'
      && bot.health === 20 && !bot.currentWindow && bot.time.timeOfDay < 12000, 'session');
    const p = position();
    const following = issued && attempt === 2 && wire.summary().air;
    check(Math.abs(p.z + 4.5) < 0.25 && p.x > -10 && p.x < (following ? 3.95 : 3) && p.y >= (following ? 70.99 : 71.99) && p.y <= 86.01, 'lane');
    check(!Object.values(bot.entities).some(e => e.id !== bot.entity.id && e.position.distanceTo(p) < 4 && !(issued && e.name === 'item')), 'interference');
  }
  function terrain() {
    guard();
    for (let x = Math.floor(position().x); x <= 4; x++) {
      const y = ground(x);
      check(['terracotta','red_sand'].includes(block(x,y-1,row)) && ['terracotta','white_terracotta','orange_terracotta'].includes(block(x,y-2,row)), 'support');
      for (let h = y; h <= y + 3; h++) check(block(x,h,row) === 'air', 'clearance');
    }
    check(bot.blockAt(target)?.name === 'red_sand' && bot.blockAt(target.offset(0,1,0))?.name === 'air'
      && bot.blockAt(target.offset(0,-1,0))?.name === 'orange_terracotta', 'target');
  }
  async function observe(stage) {
    guard();
    const { stdout } = await promisify(execFile)('python3', [observer, ...xyz.map(String)], { signal, timeout: 18000 });
    guard();
    log({ stage, transcript: stdout.trim() });
    const s = readServer(stdout, xyz);
    check(position().distanceTo(new Vec3(...s.pos)) < 0.08 && bot.entity.onGround && clear(), 'server-position');
    return s;
  }
  async function still() {
    release();
    const pose = position().clone();
    const samples = [];
    const start = performance.now();
    function tick() {
      const v = bot.entity.velocity;
      samples.push({ ms: performance.now()-start, grounded: bot.entity.onGround, clear: clear(), speed: Math.hypot(v.x,v.z), distance: pose.distanceTo(position()) });
    }
    bot.on('physicsTick', tick);
    try { await sleep(550); } finally { bot.off('physicsTick', tick); }
    guard();
    check(settled(samples, performance.now()-start), 'unsettled');
    log({ stage: 'stationary', ticks: samples.length, pos: position().clone() });
  }
  try {
    const until = performance.now() + 9000;
    while (!ready || !positioned || !wire.ready || !bot.entity?.onGround || !bot.blockAt(target)) {
      check(performance.now() < until, 'spawn-timeout'); await sleep(50);
    }
    await sleep(600);
    log({ stage: 'spawn', attempt, player: wire.player, pos: position().clone(), health: bot.health, timeOfDay: bot.time.timeOfDay, xyz });
    terrain();
    check(bot.registry.blocksByName.red_sand.defaultState === 123 && bot.registry.itemsByName.red_sand.id === 62, 'material');
    const start = await observe('before');
    check(start.block === 'red_sand' && redSand(start.inventory) === before, 'inventory-start');
    const dest = attempt === 1 ? 1.45 : 2.60;
    check(start.pos[0] < dest - 0.85 && Math.abs(start.pos[2]+4.5)<0.1, 'missing-approach');
    // Measured straight downhill line. Release before each drop: the trailing
    // edge must clear the previous block, but not overshoot the next landing.
    while (position().x < dest - 0.23) {
      terrain();
      const x = Math.floor(position().x);
      const landing = Math.min(x + 1, Math.floor(dest));
      const cutoff = landing === Math.floor(dest) ? dest - 0.24 : landing + 0.12;
      check(ground(x) === position().y && ground(x)-ground(landing) <= 2 && bot.entity.onGround, 'bad-step');
      await bot.lookAt(new Vec3(position().x+5,position().y+1.62,-4.5), true);
      terrain();
      const since = performance.now();
      bot.setControlState('forward',true);
      try {
        while (position().x < cutoff) {
          await sleep(10); terrain(); check(performance.now()-since < 1300, 'stalled');
        }
      } finally { release(); }
      await sleep(850);
      guard();
      log({ stage:'land', pos:position().clone(), health:bot.health, grounded:bot.entity.onGround });
      check(Math.floor(position().x) === landing && position().y === ground(landing) && bot.entity.onGround && position().x > x+0.3, 'landing');
    }
    await still();
    const near = await observe('near');
    check(near.block === 'red_sand' && near.tick > start.tick && redSand(near.inventory) === before && near.pos[0]-start.pos[0] > 0.8, 'no-progress');
    terrain();
    await bot.lookAt(target.offset(0.5,0.5,0.5), true);
    await sleep(200);
    terrain();
    const b = bot.blockAt(target);
    check(bot.blockAtCursor(4)?.position.equals(target) && bot.canDigBlock(b) && !b.position.equals(position().floored().offset(0,-1,0))
      && bot.entity.onGround && clear() && (!bot.heldItem || bot.heldItem.name === 'red_sand'), 'reach');
    wire.begin(bot.entity.id);
    reserve(attempt);
    issued = true;
    log({ stage:'dig-once', xyz });
    const digging = bot.dig(b,'ignore');
    const localStart = bot.targetDigBlock === b && bot._client.serializer?.writable;
    await Promise.race([digging,sleep(4500).then(()=>{throw new Error('dig-timeout');})]);
    check(localStart, 'local-start');
    const limit = performance.now()+4200;
    // The second target is one step down after mining. Only follow an
    // observed drop once the server confirms air and the floor is intact.
    if (attempt === 2) {
      await sleep(750);
      guard();
      const evidence = wire.summary();
      if (!evidence.collected && evidence.air && evidence.dirt) {
        check(block(3,70,row) === 'orange_terracotta' && block(3,71,row) === 'air' && block(4,70,row) === 'red_sand', 'pickup-landing');
        await bot.lookAt(new Vec3(4.5,72.4,-4.5), true);
        guard();
        bot.setControlState('forward',true);
        try {
          while (position().x < 3.13) {
            await sleep(10);
            guard();
            check(performance.now() < limit && block(3,70,row) === 'orange_terracotta' && position().x < 3.45, 'pickup-step');
          }
        } finally { release(); }
        await sleep(800);
        log({ stage: 'follow-drop', pos:position().clone(), health:bot.health });
      }
    }
    while (!wire.summary().complete && performance.now()<limit) await sleep(25);
    await still();
    const after = await observe('after');
    const final = await observe('stopped');
    log({ stage:'inventory', items:bot.inventory.items().map(i=>[i.name,i.count]) });
    check(after.block === 'air' && final.block === 'air' && after.tick > near.tick && final.tick > after.tick
      && redSand(after.inventory) === attempt && redSand(final.inventory) === attempt && new Vec3(...after.pos).distanceTo(new Vec3(...final.pos)) < 0.05, 'server-contradiction');
    check(wire.summary().complete && bot.inventory.items().length === 1 && bot.inventory.items()[0].name === 'red_sand'
      && bot.inventory.items()[0].count === before + 1, 'pickup-incomplete');
    log({stage:'review-server-inventory', before:start.inventory, after:after.inventory});
  } finally {
    release();
    closing = true;
    if (!ended) bot.end('field-stop');
    for(let i=0; i<100 && !ended; i++) await wait(20);
    if (!ended) bot._client.socket?.destroy();
    clearTimeout(deadline);
    process.off('SIGINT',cancel); process.off('SIGTERM',cancel);
    log({stage:'closed', issued, ended, evidence:wire.summary(), aborted:signal.aborted});
    check(ended && !signal.aborted, 'session-incomplete');
  }
}
