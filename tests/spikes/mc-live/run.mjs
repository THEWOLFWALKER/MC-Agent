import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect, settings } from './candidate.mjs';
import { capture, settled } from './wire.mjs';

const [mode, root, kind, ...coords] = process.argv.slice(2);
const output = value => console.log(JSON.stringify(value));
const blocked = reason => { output({ status: 'blocked-external', run: 'not-run', reason }); process.exitCode = 2; };
const check = (ok, reason) => { if (!ok) throw new Error(reason); };

async function consent() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  check(['vanilla', 'plugin'].includes(kind) && coords.length === 4 && coords.every(n => /^-?\d{1,8}$/.test(n)), 'target-missing');
  const [port, x, y, z] = coords.map(Number);
  check(port >= 1024 && port <= 65535 && port !== 25565 && Math.abs(x) < 29000000 && Math.abs(z) < 29000000 && y > -64 && y < 319, 'target-missing');
  const token = `ALLOW ${randomUUID().slice(0, 8)}`;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`Only if authorized: private ${kind} Java 26.1 server 127.0.0.1:${port}, dedicated offline identity ${settings.username}, isolated survival overworld. Walk east, break ONE dirt at ${x},${y},${z}, pick it up, quit. No retry. Type ${token}: `, { signal: AbortSignal.timeout(30000) });
    return answer === token;
  } finally { rl.close(); }
}

async function run({ api, Vec3 }) {
  const [port, x, y, z] = coords.map(Number);
  const target = new Vec3(x, y, z);
  const center = target.offset(0.5, 0.5, 0.5);
  const wire = capture(target);
  const result = { kind, port, target, observed: 'client-prediction-and-inbound-packets', stage: 'connect', attempts: 0, localDigStarts: 0, released: false, ended: false };
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  const deadline = setTimeout(cancel, 30000);
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  const bot = api.createBot({ ...settings, host: '127.0.0.1', port });
  const controlsClear = () => !!bot.getControlState && !bot.targetDigBlock && ['forward', 'back', 'left', 'right', 'sprint', 'sneak', 'jump'].every(k => !bot.getControlState(k));
  let identified = false, spawned = false, positioned = false, closing = false, finished = false;
  bot.on('end', () => { result.ended = true; if (!closing) cancel(); });
  for (const event of ['kicked', 'death', 'respawn', 'error', 'windowOpen']) bot.on(event, cancel);
  bot.on('spawn', () => { if (spawned) cancel(); spawned = true; });
  bot.on('forcedMove', () => { if (positioned) cancel(); positioned = true; });
  bot._client.on('packet', (p, meta) => {
    if (meta.state === 'login' && meta.name === 'success') {
      if (identified || p.username !== settings.username) cancel();
      else identified = true;
    }
    if (['add_resource_pack', 'resource_pack_send', 'transfer'].includes(meta.name)) cancel();
    if (meta.state !== 'play') return;
    try {
      wire.receive(meta.name, p);
      if (wire.summary().invalid) cancel();
    } catch { cancel(); }
  });
  const stop = () => {
    try { bot.clearControlStates?.(); } catch { cancel(); }
    try { bot.stopDigging?.(); } catch { cancel(); }
  };
  signal.addEventListener('abort', stop, { once: true });
  const guard = () => {
    signal.throwIfAborted();
    check(identified && bot._client.username === settings.username && bot.entity.id === wire.player
      && bot.version === '26.1' && bot.protocolVersion === 775 && bot.game.gameMode === 'survival'
      && bot.game.dimension === 'overworld' && bot.health > 0 && !bot.currentWindow && wire.ready, 'session');
    const p = bot.entity.position;
    check(Math.abs(p.y - y) < 0.05 && Math.abs(p.z - center.z) < 0.25 && p.x >= x - 6 && p.x < x, 'corridor');
    for (let i = Math.floor(p.x); i <= x; i++) {
      const at = new Vec3(i, y, z);
      check(['stone', 'dirt'].includes(bot.blockAt(at.offset(0, -1, 0))?.name)
        && bot.blockAt(at.offset(0, 1, 0))?.name === 'air' && (i === x || bot.blockAt(at)?.name === 'air'), 'geometry');
    }
    if (!result.attempts) check(bot.blockAt(target)?.name === 'dirt', 'target');
  };
  try {
    result.stage = 'spawn';
    while (!spawned || !positioned || !wire.ready || !bot.blockAt(target) || !bot.entity.onGround) await delay(25, null, { signal });
    guard();
    const start = bot.entity.position.clone();
    result.start = start;
    check(start.x < x - 2 && !bot.heldItem && bot.inventory.items().length === 0, 'start');
    result.stage = 'approach';
    await bot.lookAt(center, true);
    guard();
    const walkUntil = performance.now() + 2500;
    bot.setControlState('forward', true);
    while (bot.entity.position.x < x - 0.52) {
      await delay(20, null, { signal });
      guard();
      check(performance.now() < walkUntil, 'stalled');
    }
    bot.clearControlStates();
    await delay(350, null, { signal });
    guard();
    result.approach = bot.entity.position.clone();
    check(result.approach.x - start.x > 1 && result.approach.x >= x - 0.65 && bot.entity.onGround, 'movement');
    await bot.lookAt(center, true);
    await delay(100, null, { signal });
    guard();
    const block = bot.blockAt(target);
    check(bot.blockAtCursor(4)?.position.equals(target) && bot.canDigBlock(block) && !bot.heldItem, 'reach');
    result.stage = 'dig';
    wire.begin(bot.entity.id);
    result.attempts++;
    // No asynchronous rotation before the write. A resolved dig is only a local prediction.
    const digging = bot.dig(block, 'ignore');
    // In 4.39.0 targetDigBlock is set immediately after the local start write.
    // It is not evidence that any bytes arrived at the server.
    if (bot.targetDigBlock === block && bot._client.serializer?.writable) result.localDigStarts++;
    await Promise.race([digging, delay(4000, null, { signal, ref: false }).then(() => { throw new Error('dig-timeout'); })]);
    check(result.localDigStarts === 1, 'no-local-start');
    result.stage = 'pickup';
    const pickupUntil = performance.now() + 5000;
    while (!wire.summary().complete) {
      guard();
      check(performance.now() < pickupUntil, 'no-pickup');
      await delay(25, null, { signal });
    }
    result.stage = 'stop';
    stop();
    const pose = bot.entity.position.clone();
    const samples = [];
    const since = performance.now();
    const sample = () => {
      try {
        guard();
        const { position, velocity, onGround } = bot.entity;
        samples.push({ ms: performance.now() - since, grounded: onGround, clear: controlsClear(),
          distance: position.distanceTo(pose), speed: Math.hypot(velocity.x, velocity.z) });
      } catch { cancel(); }
    };
    bot.on('physicsTick', sample);
    try { await delay(550, null, { signal }); } finally { bot.off('physicsTick', sample); }
    result.localTicks = samples.length;
    check(settled(samples, performance.now() - since), 'unsettled');
    guard();
    const items = bot.inventory.items();
    check(bot.entity.position.distanceTo(pose) < 0.1 && bot.blockAt(target)?.name === 'air'
      && items.length === 1 && items[0].name === 'dirt' && items[0].count === 1, 'contradiction');
    finished = true;
  } catch { /* Never expose protocol errors or kick text. */ }
  finally {
    stop();
    result.released = controlsClear();
    closing = true;
    try {
      if (!result.ended) bot.end('probe-stop');
      const until = performance.now() + 2000;
      while (!result.ended && performance.now() < until) await delay(20);
    } finally {
      if (!result.ended) bot._client.socket?.destroy();
      clearTimeout(deadline);
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  }
  const evidence = wire.summary();
  const observed = finished && !signal.aborted && result.released && result.ended && evidence.complete;
  output({ ...result, evidence, status: observed ? 'candidate-observed' : 'indeterminate', independentServerCheck: false });
  process.exitCode = observed ? 0 : 1;
}

let started = false;
try {
  if (mode === 'inspect') output((await inspect(root)).report);
  else if (mode !== 'live' || !await consent()) blocked('not-authorized');
  else {
    const candidate = await inspect(root);
    started = true;
    await run(candidate);
  }
} catch (e) {
  if (started) { output({ status: 'indeterminate', reason: 'client-fault' }); process.exitCode = 1; }
  else blocked(/^(candidate-[a-z]+|node-version|target-missing)$/.test(e.message) ? e.message : e.name === 'AbortError' ? 'not-authorized' : 'candidate-unavailable');
}
