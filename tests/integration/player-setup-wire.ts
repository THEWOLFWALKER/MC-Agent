import { copyFileSync, cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** Copy only the trusted test dependency tree. Never edit the original or invoke its real bot loader. */
export function installInboundFixture(install: string, root: string, log: string, fixed = false, splitOffhand = false) {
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
      const fixed = ${fixed};
      const target = new Vec3(1, 5, 0);
      let started = false, dug = false;
      const stack = n => ({itemId:28,itemCount:n,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]});
      const client = Object.assign(new EventEmitter(), { write(name,p) {
        if (!fixed || name !== 'block_dig' || dug || !target.equals(p.location)) return forbidden();
        if (!started && p.status === 0) { started = true; return record('start'); }
        if (!started || p.status !== 2) return forbidden();
        dug = true;
        record('finish');
        packet('block_change',{location:target,type:0});
        packet('spawn_entity',{entityId:9,type:71,x:1.5,y:5.5,z:.5});
        packet('entity_metadata',{entityId:9,metadata:[{key:8,type:'item_stack',value:stack(1)}]});
        packet('collect',{collectorEntityId:7,collectedEntityId:9,pickupItemCount:1});
        packet('set_slot',{windowId:0,stateId:2,slot:9,item:stack(itemCount+1)});
      } });
      const packet = (name, value, state = 'play') => client.emit('packet', value, { name, state });
      const blockAt = position => position.y === 4 || (fixed && !dug && target.equals(position))
        ? { position, name: fixed && target.equals(position) ? 'grass_block' : 'stone', diggable:true,digTime:()=>1,face:1,boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }
        : { position, name: 'air', boundingBox: 'empty', shapes: [] };
      const bot = Object.assign(new EventEmitter(), {
        _client: client, version: '26.1', protocolVersion: 775, food: 20, health: 20, entities: {},
        game: { gameMode: 'survival', dimension: 'overworld' },
        ...(fixed && { time:{doDaylightCycle:true,clocks:{overworld:{rate:1,totalTicks:2000}}},canDigBlock:()=>true,clearControlStates:()=>{} }),
        entity: { id: 7, position: new Vec3(.5, 5, .5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, eyeHeight: 1.62, onGround: true },
        blockAt, world: { raycast(eye, direction, distance) {
          const hit = blockAt(eye.plus(direction.scaled(distance - .01)).floored());
          return hit.name === 'air' ? null : hit;
        } },
        setControlState: forbidden, lookAt: forbidden, dig: forbidden,
        quit() { clearInterval(heartbeat); record('quit'); bot.emit('end'); },
      });
      let hurt = false, returned = false;
      const heartbeat = setInterval(() => {
        if (!returned && existsSync(${JSON.stringify(log + '.return')})) {
          returned = true; bot.entity.position = new Vec3(.5, 5, .5); record('returned');
        }
        if (hurt && existsSync(${JSON.stringify(log + '.disconnect')})) {
          clearInterval(heartbeat); bot.emit('end'); record('disconnected'); return;
        }
        if (${splitOffhand} && itemCount === 9 && !hurt && existsSync(${JSON.stringify(log + '.hurt')})) {
          hurt = true;
          const update = {health:19,food:17,foodSaturation:2.5};
          packet('update_health',update); Object.assign(bot,update);
          packet('set_slot',{windowId:0,stateId:2,slot:9,item:stack(9)});
          packet('set_slot',{windowId:0,stateId:3,slot:45,item:{itemCount:0}});
          record('hurt');
        } else if (hurt && bot.health === 19 && existsSync(${JSON.stringify(log + '.heal')})) {
          const update = {health:20,food:17,foodSaturation:2.5};
          packet('update_health',update); Object.assign(bot,update);
          packet('set_slot',{windowId:0,stateId:4,slot:9,item:stack(6)});
          packet('set_slot',{windowId:0,stateId:5,slot:45,item:stack(3)});
          record('healed');
        }
        packet('keep_alive', {});
      }, 250);
      queueMicrotask(() => {
        packet('success', { username: 'Observer' }, 'login');
        packet('login', { entityId: 7, worldState: { name: 'minecraft:overworld', gamemode: 'survival' } });
        if (itemCount === 9) {
          const update = {health:20,food:17,foodSaturation:2.5};
          packet('update_health',update); Object.assign(bot,update);
        }
        if (fixed) { bot.entity.effects = {}; packet('held_item_slot', {slot:3}); }
        packet('map_chunk', {});
        const items = Array.from({length: 46}, () => ({ itemCount: 0 }));
        items[9] = { itemId: 28, itemCount, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] };
        if (${splitOffhand} && itemCount === 9) {
          items[9] = stack(6);
          items[45] = stack(3);
        }
        packet('window_items', { windowId: 0, stateId: 1, items, carriedItem: { itemCount: 0 } });
        bot.emit('forcedMove'); bot.emit('spawn');
      });
      return bot;
    };
  `, { flag: 'wx', mode: 0o600 });
  if (createRequire(join(root, 'node_modules/mineflayer/package.json')).resolve('mineflayer') !== target) throw Error('unsafe bot entry');
}
