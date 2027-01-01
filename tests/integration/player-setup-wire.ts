import { copyFileSync, cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** Copy only the trusted test dependency tree. Never edit the original or invoke its real bot loader. */
export function installInboundFixture(install: string, root: string, log: string) {
  const source = realpathSync(install), modules = join(source, 'node_modules');
  const entry = 'node_modules/mineflayer/index.js';
  mkdirSync(root, { mode: 0o700 });
  copyFileSync(join(source, 'package-lock.json'), join(root, 'package-lock.json'));
  cpSync(modules, join(root, 'node_modules'), { recursive: true, filter: path => path !== join(source, entry) });
  const target = join(root, entry);
  if (realpathSync(join(root, 'node_modules/mineflayer')) !== join(root, 'node_modules/mineflayer')) throw Error('invalid fixture root');
  // Only this export is substituted. The worker still resolves the original 26.1 data, uses the
  // original lock and validates the exact versions. Synthesize decoded inbound events, not a socket.
  writeFileSync(target, `
    const { EventEmitter } = require('node:events');
    const { appendFileSync, existsSync } = require('node:fs');
    const { Vec3 } = require('vec3');
    const record = event => appendFileSync(${JSON.stringify(log)}, event + '\\n', { mode: 0o600 });
    // Test worker only. It may listen and answer incoming HTTP, never initiate an outbound connection.
    const noEgress = () => { record('unexpected-egress'); throw Error('no outbound test traffic'); };
    require('node:net').Socket.prototype.connect = noEgress;
    globalThis.fetch = noEgress;
    exports.createBot = options => {
      if (options.version !== '26.1' || options.auth !== 'offline' || options.username !== 'Observer' ||
        options.host !== '127.0.0.1' || options.port !== 12435 || !process.connected) throw Error('wrong fixture');
      const itemCount = existsSync(${JSON.stringify(log)}) ? 11 : 9;
      record('joined');
      const forbidden = () => { record('unexpected-action'); throw Error('no actions'); };
      const client = Object.assign(new EventEmitter(), { write: forbidden });
      const packet = (name, value, state = 'play') => client.emit('packet', value, { name, state });
      const blockAt = position => position.y === 4
        ? { position, name: 'stone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
        : { position, name: 'air', boundingBox: 'empty', shapes: [] };
      const bot = Object.assign(new EventEmitter(), {
        _client: client, version: '26.1', protocolVersion: 775, food: 20, health: 20, entities: {},
        game: { gameMode: 'survival', dimension: 'overworld' },
        entity: { id: 7, position: new Vec3(.5, 5, .5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.62, onGround: true },
        blockAt, world: { raycast(eye, direction, distance) {
          const hit = blockAt(eye.plus(direction.scaled(distance - .01)).floored());
          return hit.name === 'air' ? null : hit;
        } },
        setControlState: forbidden, lookAt: forbidden, dig: forbidden,
        quit() { clearInterval(heartbeat); record('quit'); bot.emit('end'); },
      });
      const heartbeat = setInterval(() => packet('keep_alive', {}), 250);
      queueMicrotask(() => {
        packet('success', { username: 'Observer' }, 'login');
        packet('login', { entityId: 7, worldState: { name: 'minecraft:overworld', gamemode: 'survival' } });
        packet('map_chunk', {});
        const items = Array.from({length: 46}, () => ({ itemCount: 0 }));
        items[9] = { itemId: 28, itemCount, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] };
        packet('window_items', { windowId: 0, stateId: 1, items, carriedItem: { itemCount: 0 } });
        bot.emit('forcedMove'); bot.emit('spawn');
      });
      return bot;
    };
  `, { flag: 'wx', mode: 0o600 });
  if (createRequire(join(root, 'node_modules/mineflayer/package.json')).resolve('mineflayer') !== target) throw Error('unsafe bot entry');
}
