import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import type { Selection } from './player-contract.js';

export type Launch = {
  mode: Selection['mode']; db: string; config: string; webRoot: string;
  pair: string; init: boolean; apiKeyFile?: string; landmark?: true;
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

async function serve(input: Launch) {
  const { db, config, webRoot, mode, pair, init, apiKeyFile } = input;
  const inventory = mode === 'inventory', questions = mode === 'questions', commission = mode === 'commission';
  const landmark = Object.hasOwn(input, 'landmark');
  if (landmark && (!inventory || input.landmark !== true)) lost();
  if ((!inventory && !questions && !commission) || (init && !commission) || Boolean(apiKeyFile) === inventory) lost();
  const { buildServeStartupDocument, runServe } = await import('../cli/main.js');
  const code = readFileSync(pair, 'utf8');
  if (!/^[a-f0-9]{40}$/.test(code) || !process.connected) lost();
  const profile = 'minecraft-26.1-candidate';
  await runServe({ db, config, webRoot, port: '0', host: '127.0.0.1', profile, pairing: true,
    ...(commission ? { playerCommission: true, initPlayerCommission: init, pairCodeFile: pair, apiKeyFile }
      : { pairingCode: code, ...(questions && { playerReadonly: true, apiKeyFile }) }),
  }, {
    inventory, ...(landmark && { landmark: true as const }),
    ready(doc: string) {
      const actual = JSON.parse(doc);
      const url = actual.listening;
      if (phase !== 'starting' || !process.connected || typeof url !== 'string') lost();
      const expected = buildServeStartupDocument({
        url, profile, db, pairing: true, webRoot, config: { path: config, profile, allowModelNetwork: !inventory },
        playerInventory: inventory, playerReadonly: questions, playerCommission: commission,
      }, { isTty: false });
      if (!isDeepStrictEqual(actual, JSON.parse(expected)) || (inventory && actual.playerInventory !== true)) lost();
      phase = 'running';
      process.send!({ url, code }, (error: Error | null) => { if (error) lost(); });
    },
  });
  if (phase !== 'stopping' || !process.connected || process.exitCode) lost();
  process.send!('clean', (error: Error | null) => process.exit(error ? 2 : 0));
}
