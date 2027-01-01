import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';

const lockHash = '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164';
export const settings = {
  version: '26.1', username: 'FecProbe26', auth: 'offline', respawn: false,
  logErrors: false, hideErrors: true, plugins: { resource_pack: false },
};
function requireFact(ok, reason) { if (!ok) throw new Error(reason); }

export async function inspect(root) {
  requireFact(process.versions.node.split('.')[0] === '22', 'node-version');
  requireFact(root && isAbsolute(root), 'candidate-missing');
  let dir, lock;
  try {
    dir = realpathSync(root);
    lock = readFileSync(join(dir, 'package-lock.json'));
  } catch { throw new Error('candidate-missing'); }
  requireFact(createHash('sha256').update(lock).digest('hex') === lockHash, 'candidate-lock');
  // Only load an operator-trusted, isolated npm ci tree. The lock is a version
  // gate, not an attestation that arbitrary local JS is safe to execute.
  const load = createRequire(join(dir, 'node_modules/mineflayer/package.json'));
  for (const [name, spec] of Object.entries(JSON.parse(lock).packages)) {
    if (!name) continue;
    const path = join(dir, name, 'package.json');
    requireFact(realpathSync(path) === path && JSON.parse(readFileSync(path, 'utf8')).version === spec.version, 'candidate-version');
  }
  for (const name of ['mineflayer', 'minecraft-protocol', 'minecraft-data', 'vec3', 'prismarine-registry']) {
    requireFact(load.resolve(name).startsWith(join(dir, 'node_modules', name) + '/'), 'candidate-resolution');
  }
  const api = load('mineflayer');
  const data = load('minecraft-data')('26.1');
  requireFact(api.testedVersions.includes('26.1') && data.version.version === 775 && data.version.dataVersion === 4786
    && data.entitiesByName.item.id === 71 && data.entitiesByName.item.metadataKeys[8] === 'item'
    && data.itemsByName.dirt.id === 28 && data.blocksByName.air.defaultState === 0 && data.blocksByName.dirt.defaultState === 10, 'candidate-protocol');
  // The explicit client prevents Mineflayer from creating a network client.
  const client = Object.assign(new EventEmitter(), { version: '26.1', end(reason) { this.emit('end', reason); } });
  load('minecraft-protocol/src/client/pluginChannels.js')(client, { version: settings.version, validateChannelProtocol: false });
  const probe = api.createBot({ ...settings, client });
  await once(probe, 'inject_allowed', { signal: AbortSignal.timeout(1500) });
  for (const method of ['lookAt', 'setControlState', 'getControlState', 'clearControlStates', 'blockAt', 'blockAtCursor', 'canDigBlock', 'dig', 'stopDigging', 'quit']) {
    requireFact(typeof probe[method] === 'function', 'candidate-api');
  }
  probe.clearControlStates();
  probe.stopDigging();
  requireFact(probe.inventory.slots.length === 46 && !probe.getControlState('forward') && !probe.acceptResourcePack, 'candidate-plugins');
  const end = once(probe, 'end', { signal: AbortSignal.timeout(1500) });
  probe.quit('socketless');
  requireFact((await end)[0] === 'socketless', 'candidate-close');
  return { api, Vec3: load('vec3').Vec3, report: { status: 'api-only', lockHash, protocol: 775, dataVersion: 4786, mineflayer: '4.39.0', connected: false } };
}
