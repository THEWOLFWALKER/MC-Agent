import { isDeepStrictEqual } from 'node:util';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Selection } from './player-contract.js';

export type Launch = {
  mode: Selection['mode']; db: string; config: string; webRoot: string;
  pair: string; init: boolean; apiKeyFile?: string; landmark?: true; inventoryOnly?: true;
  binding?: { profile: string; run: string; code: string };
};

// Only a fork with an IPC parent can enter. Losing the parent never authorizes a
// clean receipt; do not wait for a connection, a provider or another game tick.
function lost(): never { process.exit(2); }
if (!process.connected || !process.send) lost();
process.umask(0o077);
process.once('disconnect', lost);
process.on('error', lost);
let phase: 'waiting' | 'starting' | 'running' | 'stopping' = 'waiting';
process.on('message', message => {
  if (phase === 'waiting') {
    phase = 'starting';
    void serve(message as Launch).catch(lost);
  } else if (message === 'stop' && phase === 'running') {
    phase = 'stopping';
    if (!process.emit('SIGTERM', 'SIGTERM')) lost();
  } else lost();
});

function verifyFile(path: string, expected: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || (s.mode & 0o7777) !== 0o600 ||
      s.size !== Buffer.byteLength(expected) || !readFileSync(fd).equals(Buffer.from(expected))) lost();
  } finally { closeSync(fd); }
}

function verifyBinding({ db, config, pair, binding }: Launch) {
  if (!binding || !isDeepStrictEqual(Object.keys(binding).sort(), ['code', 'profile', 'run']) ||
    typeof binding.profile !== 'string' || !binding.profile.trim() || Buffer.byteLength(binding.profile) > 16384 ||
    typeof binding.run !== 'string' || !/^[a-f0-9]{32}$/.test(binding.run) ||
    typeof binding.code !== 'string' || !/^[a-f0-9]{40}$/.test(binding.code)) lost();
  const state = dirname(db);
  if (state === '/' || state !== resolve(state) || realpathSync.native(state) !== state || db !== join(state, 'player.sqlite') ||
    config !== join(state, 'profile.json') || pair !== join(state, 'pair.code')) lost();
  verifyFile(join(state, 'active'), binding.run);
  verifyFile(config, binding.profile);
  verifyFile(pair, binding.code);
  return Object.freeze(binding);
}

async function serve(input: Launch) {
  const { db, config, webRoot, mode, pair, init, apiKeyFile } = input;
  const inventory = mode === 'inventory', questions = mode === 'questions', fixed = mode === 'fixed';
  const commission = mode === 'commission' || fixed;
  const landmark = Object.hasOwn(input, 'landmark');
  const inventoryOnly = Object.hasOwn(input, 'inventoryOnly');
  if (inventoryOnly && (!inventory || landmark || input.inventoryOnly !== true)) lost();
  if (landmark && (!inventory || input.landmark !== true)) lost();
  if ((!inventory && !questions && !commission) || typeof init !== 'boolean' || (init && !commission)) lost();
  // The parent must omit unused fields, not supply them as false or empty.
  const model = questions || mode === 'commission';
  const keys = ['config', 'db', 'init', 'mode', 'pair', 'webRoot'];
  if (inventoryOnly) keys.push('inventoryOnly');
  if (fixed || inventoryOnly) keys.push('binding');
  if (model) keys.push('apiKeyFile');
  if (landmark) keys.push('landmark');
  if (!isDeepStrictEqual(Object.keys(input).sort(), keys.sort()) ||
    (model ? typeof apiKeyFile !== 'string' || !apiKeyFile : 'apiKeyFile' in input)) lost();
  const binding = fixed || inventoryOnly ? verifyBinding(input) : undefined;
  const { buildServeStartupDocument, runServe } = await import('../cli/main.js');
  const code = binding ? binding.code : readFileSync(pair, 'utf8');
  if (!/^[a-f0-9]{40}$/.test(code) || !process.connected) lost();
  const profile = 'minecraft-26.1-candidate';
  await runServe({ db, config, webRoot, port: '0', host: '127.0.0.1', profile, pairing: true,
    ...(commission ? { playerCommission: true, initPlayerCommission: init, pairCodeFile: pair, ...(!fixed && { apiKeyFile }) }
      : { pairingCode: code, ...(questions && { playerReadonly: true, apiKeyFile }) }),
  }, {
    inventory, ...(binding && { binding }), ...(fixed && { fixed: true as const }),
    ...(inventoryOnly && { inventoryOnly: true as const }), ...(landmark && { landmark: true as const }),
    ready(doc: string) {
      const actual = JSON.parse(doc);
      const url = actual.listening;
      if (phase !== 'starting' || !process.connected || typeof url !== 'string') lost();
      const expected = buildServeStartupDocument({
        url, profile, db, pairing: true, webRoot, config: { path: config, profile, allowModelNetwork: !inventory && !fixed },
        playerInventory: inventory, playerReadonly: questions, playerCommission: commission, ...(fixed && { fixed: true as const }),
      }, { isTty: false });
      if (!isDeepStrictEqual(actual, JSON.parse(expected)) || (inventory && actual.playerInventory !== true)) lost();
      // Startup can yield between IPC admission and pairing. Do not publish an obsolete session.
      if (inventoryOnly) verifyBinding(input);
      phase = 'running';
      process.send!({ url, code }, (error: Error | null) => { if (error) lost(); });
    },
  });
  if (phase !== 'stopping' || !process.connected || process.exitCode) lost();
  process.send!('clean', (error: Error | null) => process.exit(error ? 2 : 0));
}
