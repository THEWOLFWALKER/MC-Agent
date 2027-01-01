import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openSetupHost } from './player-child.js';
import { createSetupController } from './player-controller.js';
import { createSetupHttp } from './player-http.js';

export async function runPlayerSetup(options: { root: string; state: string; targetPort: string; apiKeyFile?: string }) {
  const port = Number(options.targetPort);
  if (!process.stdout.isTTY || !process.stdin.isTTY || process.platform !== 'linux' || process.versions.node.split('.')[0] !== '22'
    || !/^[1-9]\d{3,4}$/.test(options.targetPort) || port < 1024 || port > 65535) throw Error('setup-terminal-or-platform');
  const webRoot = fileURLToPath(new URL('../web', import.meta.url));
  const code = randomBytes(20).toString('hex');
  const host = openSetupHost({ root: options.root, state: options.state, port, webRoot,
    ...('apiKeyFile' in options && { apiKeyFile: options.apiKeyFile }) });
  let stop!: () => void;
  const untilStop = new Promise<void>(resolve => { stop = resolve; });
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, stop);
  try {
    const controller = createSetupController(host);
    const server = await createSetupHttp({ controller, code, webRoot });
    try {
      const addr = server.server.address();
      if (!addr || typeof addr === 'string') throw Error('setup-bind');
      process.stdout.write(`Open http://127.0.0.1:${addr.port}/  ·  Pair once / 一次性配对码: ${code}\nCtrl+C: stop session and wizard / 停止会话并退出\n`);
      await untilStop;
    } finally { await server.close(); }
    const { phase } = controller.status();
    if (phase !== 'idle') throw Error('setup-stop-unconfirmed');
    process.stdout.write('Stopped. / 会话与设置向导已停止。\n');
  } finally {
    for (const signal of signals) process.off(signal, stop);
    host.close();
  }
}
