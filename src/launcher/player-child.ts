import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SetupChild, SetupHost, Selection } from './player-contract.js';
import type { Launch } from './player-worker.js';
import { openPlayerFiles } from './player-files.js';
import { playerWebRoot } from '../server/player-readonly.js';

type Options = Parameters<typeof openPlayerFiles>[0] & { webRoot: string };
const worker = fileURLToPath(new URL('./player-worker.js', import.meta.url));
const unavailable = () => Error('player-setup-unavailable');
function check(ok: unknown): asserts ok { if (!ok) throw unavailable(); }

export function openSetupHost(options: Options, inventoryOnly?: true): SetupHost & { close(): void } {
  check(inventoryOnly === undefined || inventoryOnly === true);
  if (inventoryOnly) check(!('apiKeyFile' in options) && Reflect.ownKeys(options).length === 4 &&
    ['state', 'root', 'port', 'webRoot'].every(k => Object.hasOwn(options, k)));
  const { state, root, port, webRoot, apiKeyFile } = options;
  let files: ReturnType<typeof openPlayerFiles> | undefined;
  try { files = openPlayerFiles({ state, root, port, ...('apiKeyFile' in options && { apiKeyFile }) }, inventoryOnly); } catch { /* show triage, never recreate */ }
  let blocked = !files;
  let revoke: (() => void) | undefined;
  let preview: string | undefined;

  function verify(selection: Selection) {
    check(!blocked && !revoke && files);
    const flag = Object.getOwnPropertyDescriptor(selection, 'landmark');
    check(!flag || (flag.enumerable && flag.value === true && selection.mode === 'inventory'));
    // Keep the old file schema and stopped receipt strict; only the host binds this launch bit.
    const profile = { ...selection };
    if (inventoryOnly) check(profile.mode === 'inventory' && profile.approach === false && !('landmark' in selection)
      && !('apiKeyFile' in options) && !('apiKeyFile' in selection));
    delete profile.landmark;
    const web = playerWebRoot(webRoot, []);
    check(web === webRoot && ![state,root,...(apiKeyFile ? [apiKeyFile] : [])].some(p => resolve(p) === web || resolve(p).startsWith(web + '/')));
    if (profile.mode === 'fixed') check(!('apiKeyFile' in options));
    if (profile.mode === 'questions' || profile.mode === 'commission') {
      check(apiKeyFile && !['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy',
        'NODE_TLS_REJECT_UNAUTHORIZED','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE','SSL_CERT_DIR','NODE_USE_ENV_PROXY','NODE_USE_SYSTEM_CA'].some(k => process.env[k])
        && !/--(?:use-env-proxy|use-openssl-ca|use-system-ca)/.test(`${process.env.NODE_OPTIONS ?? ''} ${process.execArgv.join(' ')}`));
    }
    const stamp = [worker, resolve(web,'index.html')].map(file => {
      const s = lstatSync(file, { bigint: true });
      check(s.isFile() && !(s.mode & 0o022n));
      return `${s.dev}:${s.ino}:${s.ctimeNs}`;
    });
    const fingerprint = JSON.stringify([files.verify(profile), ...stamp, Boolean(flag)]);
    return { fingerprint, profile, enabled: Boolean(flag) };
  }
  function prepare(selection: Selection) {
    preview = undefined;
    try { return preview = verify(selection).fingerprint; } catch { throw unavailable(); }
  }

  async function start(selection: Selection, signal: AbortSignal): Promise<SetupChild> {
    const expected = preview;
    preview = undefined;
    check(!signal.aborted && expected && files);
    const { fingerprint, profile, enabled } = verify(selection);
    check(expected === fingerprint);
    let proc: ChildProcess;
    let launch: Launch;
    let code: string;
    try {
      const run = files.begin(profile);
      code = run.code;
      check(profile.mode === 'fixed' || inventoryOnly ? run.binding && run.binding.code === code : !run.binding);
      launch = { db: run.db, config: run.config, pair: run.pair, init: run.init, mode: profile.mode, webRoot,
        ...(inventoryOnly && { inventoryOnly }),
        ...(run.binding && { binding: run.binding }),
        ...(enabled && { landmark: true }), ...((profile.mode === 'questions' || profile.mode === 'commission') && { apiKeyFile }) };
      // Keep terminal SIGINT in the launcher. Retain the referenced IPC lifeline:
      // only its explicit stop may authorize a clean receipt; disconnect revokes.
      proc = fork(worker, [], { execPath: process.execPath, execArgv: [], cwd: '/', env: {},
        stdio: ['ignore','ignore','ignore','ipc'], detached: true });
    } catch {
      blocked = true;
      try { files.close(); } catch { /* preserve dirty */ }
      throw unavailable();
    }
    const store = files;
    return new Promise<SetupChild>((ready, reject) => {
      let running = false, stopping = false, acknowledged = false, failed = false, settled = false;
      let finish!: () => void;
      const exited = new Promise<void>(resolve => { finish = resolve; });
      let clean = false;
      let timer = setTimeout(fail, 35_000);
      function complete(code: number | null) {
        if (settled) return;
        settled = true; clearTimeout(timer); signal.removeEventListener('abort', fail);
        revoke = undefined;
        clean = !failed && running && stopping && acknowledged && code === 0;
        try { store.end(clean); } catch { clean = false; }
        if (!clean) blocked = true;
        if (!running) reject(unavailable());
        finish();
      }
      function fail() {
        if (settled || failed) return;
        failed = true; blocked = true; clearTimeout(timer);
        timer = setTimeout(() => complete(null), 3_000);
        try { proc.kill('SIGKILL'); } catch { /* bounded wait; no clean receipt */ }
      }
      function send(message: Launch | 'stop') {
        try { proc.send(message, error => { if (error) fail(); }); } catch { fail(); }
      }
      async function stop() {
        if (!stopping && !failed && !settled) {
          stopping = true;
          timer = setTimeout(fail, 10_000);
          send('stop');
        }
        await exited;
        if (!clean) throw unavailable();
      }
      revoke = fail;
      proc.once('exit', complete);
      proc.once('error', fail);
      proc.once('disconnect', () => { if (!acknowledged) fail(); });
      proc.on('message', (message: unknown) => {
        if (failed || settled) return;
        if (running) {
          if (stopping && !acknowledged && message === 'clean') acknowledged = true;
          else fail();
          return;
        }
        if (!message || typeof message !== 'object' || Object.keys(message).length !== 2 || !('url' in message) || !('code' in message)) return fail();
        const { url } = message;
        const match = typeof url === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(url);
        if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535 || message.code !== code || signal.aborted) return fail();
        clearTimeout(timer); running = true;
        signal.removeEventListener('abort', fail);
        ready({ url: String(url), code, exited, stop });
      });
      signal.addEventListener('abort', fail, { once: true });
      if (signal.aborted) fail(); else send(launch);
    });
  }
  return {
    port, modelAvailable: Boolean(apiKeyFile), get saved() { return files?.saved; }, get blocked() { return blocked; },
    prepare, start,
    close() {
      blocked = true;
      if (revoke) revoke();
      else files?.close();
    },
  };
}
