import { lstatSync, mkdirSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { checkNewBagInstall } from './player-files.js';
import { playerReadiness } from './player-readiness.js';
import { runPlayerSetup } from './player-setup.js';
import { playerWebRoot } from '../server/player-readonly.js';

function requireCondition(value: unknown): asserts value {
  if (!value) throw Error('first-bag-rejected');
}
const absolute = (p: string) => p.length > 1 && p.startsWith('/') && !/[\u0000-\u001f\u007f]/.test(p) && resolve(p) === p;
export function parseBag(args: string[]) {
  const [install,root,storage,state,target,port,create] = args;
  requireCondition(install === '--root' && storage === '--state' && target === '--target-port'
    && (args.length === 6 || (args.length === 7 && create === '--init-state'))
    && root && state && port && absolute(root) && absolute(state) && !state.endsWith('/.git') && root !== state
    && !root.startsWith(state + '/') && !state.startsWith(root + '/')
    && /^[1-9][0-9]{3,4}$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535);
  return { root, state, port: Number(port), init: create !== undefined };
}

function checkNewBagPath(root: string, state: string) {
  const uid = process.getuid?.();
  requireCondition(uid !== undefined && uid === process.geteuid?.() && absolute(root) && absolute(state)
    && !state.endsWith('/.git') && !root.startsWith(state + '/') && !state.startsWith(root + '/') && root !== state
    && realpathSync.native(root) === root && realpathSync.native(dirname(state)) === dirname(state));
  for (let p = dirname(state); ; p = dirname(p)) {
    const s = lstatSync(p);
    requireCondition(s.isDirectory() && (s.uid === uid || s.uid === 0)
      && (!(s.mode & 0o022) || (p !== dirname(state) && s.uid === 0 && (s.mode & 0o1000)))
      && !lstatSync(join(p,'.git'),{throwIfNoEntry:false}));
    if (p === '/') break;
  }
  requireCondition(!lstatSync(state, { throwIfNoEntry: false }));
  return uid;
}

/** Single exclusive leaf, in a trusted existing parent. No permission fixes or cleanup. */
export function createPrivateBag(root: string, state: string) {
  const uid = checkNewBagPath(root, state);
  mkdirSync(state,{mode:0o700});
  const s = lstatSync(state);
  requireCondition(s.isDirectory() && s.uid === uid && (s.mode & 0o7777) === 0o700);
}

function built() {
  const webRoot = fileURLToPath(new URL('../web',import.meta.url));
  const worker = fileURLToPath(new URL('./player-worker.js',import.meta.url));
  requireCondition(playerWebRoot(webRoot,[]) === webRoot);
  function check(p: string) {
    const s = lstatSync(p);
    requireCondition(s.isFile() && s.size > 0 && !(s.mode & 0o022) && realpathSync.native(p) === p);
  }
  check(worker);
  for (const screen of ['index.html','setup.html']) {
    const file = join(webRoot,screen);
    check(file);
    const assets = Array.from(readFileSync(file,'utf8').matchAll(/(?:src|href)="\/?(assets\/[a-zA-Z0-9_.-]+)"/g), m => m[1]!);
    requireCondition(assets.some(a => a.endsWith('.js')));
    for (const asset of assets) check(join(webRoot,asset));
  }
  new Database(':memory:').close();
}

export async function firstBag(args: string[]) {
  if (args.length === 1 && args[0] === '--check-build') {
    try { built(); return 'build-checked'; } catch { return 'build'; }
  }
  let opt;
  try { opt = parseBag(args); } catch { return 'arguments'; }
  try { built(); } catch { return 'build'; }
  const {root,state,port,init} = opt;
  if (init) {
    // Reject unsafe or occupied paths before inspecting installation files.
    // Recheck the parent chain after inspection, immediately before exclusive mkdir.
    try { checkNewBagPath(root,state); } catch { return 'directory'; }
    try { checkNewBagInstall(root); } catch { return 'install-unverified'; }
    try { createPrivateBag(root,state); } catch { return 'directory'; }
    process.stdout.write('已创建私有目录，之后请去掉 --init-state。 / Directory created; omit --init-state next time.\n');
  }
  const reason = playerReadiness({root,state,port}).reason;
  if (reason !== 'local-checks-passed') return reason;
  process.stdout.write(`本机检查通过，仅查背包。确认前不会登录。 / Local checks passed. Inventory only. Confirm before joining 127.0.0.1:${port}.\n`);
  try {
    await runPlayerSetup({root,state,targetPort:String(port)},true);
    return 'stopped';
  } catch { return 'unconfirmed'; }
}
