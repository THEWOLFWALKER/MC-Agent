import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openSetupHost } from './player-child.js';
import { createSetupController } from './player-controller.js';
import { createSetupHttp } from './player-http.js';

type SetupOptions = { root: string; state: string; targetPort: string; apiKeyFile?: string };

function bagOptions(options: SetupOptions): SetupOptions {
  try {
    // Never evaluate accessors or forward a credential reference, even an empty one.
    const keys = ['root','state','targetPort'] as const;
    if (Object.getPrototypeOf(options) !== Object.prototype || 'apiKeyFile' in options || Reflect.ownKeys(options).length !== keys.length) throw Error();
    const fields = Object.getOwnPropertyDescriptors(options);
    const read = (key: typeof keys[number]): string => {
      const field = fields[key];
      if (!field?.enumerable || typeof field.value !== 'string' || !field.value.length) throw Error();
      return field.value;
    };
    return { root: read('root'), state: read('state'), targetPort: read('targetPort') };
  } catch { throw Error('setup-configuration-invalid'); }
}

export async function runPlayerSetup(options: SetupOptions, inventoryOnly?: true) {
  if (inventoryOnly !== undefined && inventoryOnly !== true) throw Error('setup-configuration-invalid');
  if (inventoryOnly) options = bagOptions(options);
  const port = Number(options.targetPort);
  if (!process.stdout.isTTY || !process.stdin.isTTY || process.platform !== 'linux' || process.versions.node.split('.')[0] !== '22'
    || !/^[1-9]\d{3,4}$/.test(options.targetPort) || port < 1024 || port > 65535) throw Error('setup-terminal-or-platform');
  try { await serve(options, port, inventoryOnly); }
  catch (error) {
    if (!inventoryOnly) throw error;
    throw Error('setup-session-unconfirmed');
  }
}

async function serve(options: SetupOptions, port: number, inventoryOnly?: true) {
  const webRoot = fileURLToPath(new URL('../web', import.meta.url));
  const code = randomBytes(20).toString('hex');
  const host = openSetupHost({ root: options.root, state: options.state, port, webRoot,
    ...(!inventoryOnly && 'apiKeyFile' in options && { apiKeyFile: options.apiKeyFile }) }, inventoryOnly);
  let stop!: () => void;
  const untilStop = new Promise<void>(resolve => { stop = resolve; });
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, stop);
  try {
    const controller = createSetupController(host, inventoryOnly);
    if (inventoryOnly && controller.status().phase !== 'idle') throw Error('setup-state-uncertain');
    const server = await createSetupHttp({ controller, code, webRoot });
    try {
      const addr = server.server.address();
      if (!addr || typeof addr === 'string') throw Error('setup-bind');
      process.stdout.write(`Open http://127.0.0.1:${addr.port}/  ·  Pair once / 一次性配对码: ${code}\nCtrl+C: stop session and wizard / 停止会话并退出\n`);
      await untilStop;
    } finally { await server.close(); }
    const { phase } = controller.status();
    if (phase !== 'idle') throw Error('setup-stop-unconfirmed');
  } finally {
    for (const signal of signals) process.off(signal, stop);
    host.close();
  }
  process.stdout.write('Stopped. / 会话与设置向导已停止。\n');
}
