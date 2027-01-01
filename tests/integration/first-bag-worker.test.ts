import { afterEach, expect, it, vi } from 'vitest';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { openPlayerFiles } from '../../src/launcher/player-files.js';
import type { Selection } from '../../src/launcher/player-contract.js';

const selection: Selection = { mode: 'inventory', version: '26.1', auth: 'offline', username: 'Offline', world: 'test', port: 35578, approach: false };
const install = vi.hoisted(() => {
  const names = ['mineflayer', 'minecraft-protocol', 'minecraft-data', 'vec3', 'prismarine-registry'];
  return { names, bytes: JSON.stringify({ packages: Object.fromEntries(names.map(n => [`node_modules/${n}`, { version: '1.0.0' }])) }) };
});
vi.mock('node:crypto', async load => {
  const actual = await load<typeof import('node:crypto')>();
  return { ...actual, createHash(algorithm: string) {
    const hash = actual.createHash(algorithm), update = hash.update.bind(hash);
    return Object.assign(hash, { update: (data: string | Buffer) => Buffer.isBuffer(data) && data.toString() === install.bytes
      ? { digest: () => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' } : update(data) });
  } };
});
const prefix = join(realpathSync(tmpdir()), 'first-bag-test-');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    if (realpathSync(dir) !== dir || !dir.startsWith(prefix)) throw Error('bad fixture');
    rmSync(dir, { recursive: true });
  }
});
function fixture() {
  const dir = mkdtempSync(prefix); dirs.push(dir);
  const root = join(dir, 'install'), state = join(dir, 'state');
  mkdirSync(state, { mode: 0o700 }); mkdirSync(root);
  writeFileSync(join(root, 'package-lock.json'), install.bytes);
  for (const name of install.names) {
    const pkg = join(root, 'node_modules', name); mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    writeFileSync(join(pkg, 'index.js'), 'throw Error("unexpected execution")');
  }
  return { root, state, port: selection.port };
}
it('binds only the dedicated inventory launch, never enables approach, a landmark or a provider', () => {
  const env = fixture(), files = openPlayerFiles(env, true);
  expect(() => openPlayerFiles({ ...env, apiKeyFile: undefined }, true)).toThrow();
  for (const change of [{ mode: 'fixed' }, { mode: 'commission' }, { mode: 'questions' }, { approach: true }, { landmark: true }]) {
    expect(() => files.verify({ ...selection, ...change } as Selection)).toThrow();
  }
  files.verify(selection);
  const run = files.begin(selection);
  expect(run.init).toBe(false);
  expect(run.binding?.code === run.code && run.binding.run === readFileSync(join(env.state, 'active'), 'utf8')).toBe(true);
  expect(run.binding?.profile === readFileSync(run.config, 'utf8')).toBe(true);
  expect(JSON.parse(run.binding!.profile)).toStrictEqual({ profile: 'minecraft-26.1-candidate', targetHost: '127.0.0.1', targetPort: env.port,
    allowMinecraftUpstream: true, allowModelNetwork: false, candidate: { root: env.root, username: selection.username, world: selection.world, maxDigs: 0 } });
  files.close();
  const ordinary = openPlayerFiles(fixture()); ordinary.verify(selection);
  expect(ordinary.begin(selection).binding).toBeUndefined(); ordinary.close();
});

// Only transpile the two IPC endpoints in a disposable directory. No real CLI or transport.
async function endpoints() {
  const env = fixture(), dir = join(env.state, 'sandbox'); mkdirSync(dir);
  for (const part of ['launcher', 'cli', 'server', 'web']) mkdirSync(join(dir, part));
  writeFileSync(join(dir, 'web/index.html'), 'fixture');
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (const name of ['player-child', 'player-worker']) {
    const src = readFileSync(new URL(`../../src/launcher/${name}.ts`, import.meta.url), 'utf8');
    writeFileSync(join(dir, `launcher/${name}.js`), ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
  }
  writeFileSync(join(dir, 'server/player-readonly.js'), 'export const playerWebRoot = root => root;');
  writeFileSync(join(dir, 'launcher/player-files.js'), `
    import { writeFileSync } from 'node:fs';
    export function openPlayerFiles({state},only) {
      return { verify:s=>JSON.stringify(s),begin(){
        if(only!==true)throw Error();
        const binding={profile:'{}',run:'b'.repeat(32),code:'a'.repeat(40)};
        const config=state+'/profile.json',pair=state+'/pair.code';
        for(const [path,value] of [[config,binding.profile],[pair,binding.code],[state+'/active',binding.run]])writeFileSync(path,value,{mode:0o600});
        return {db:state+'/player.sqlite',config,pair,code:binding.code,binding,init:false};
      },end(){},close(){}};
    }`);
  writeFileSync(join(dir, 'cli/main.js'), `
    import { writeFileSync } from 'node:fs';
    export const buildServeStartupDocument = f => JSON.stringify({listening:f.url,playerInventory:f.playerInventory});
    export async function runServe(o,h){
      const safe=Object.keys(h).sort().join(',')==='binding,inventory,inventoryOnly,ready' && h.inventory===true && h.inventoryOnly===true &&
        h.binding.code===o.pairingCode && h.binding.run==='b'.repeat(32) && h.binding.profile==='{}' &&
        Object.keys(o).sort().join(',')==='config,db,host,pairing,pairingCode,port,profile,webRoot';
      writeFileSync(o.webRoot+'/called',String(safe));
      if (o.webRoot.endsWith('/swap')) writeFileSync(o.config,'changed');
      await new Promise(resolve=>{ process.once('SIGTERM',resolve);h.ready(buildServeStartupDocument({url:'http://127.0.0.1:41111',playerInventory:true})); });
    }`);
  const path = pathToFileURL(join(dir, 'launcher/player-child.js')).href;
  const { openSetupHost }: typeof import('../../src/launcher/player-child.js') = await import(/* @vite-ignore */path);
  return { openSetupHost, worker: join(dir, 'launcher/player-worker.js'), options: { ...env, webRoot: join(dir, 'web') } };
}
it('checks both preflight and start, then passes only the bound inventory contract to the synthetic CLI', async () => {
  const { openSetupHost, options } = await endpoints();
  expect(() => openSetupHost({ ...options, apiKeyFile: undefined }, true)).toThrow();
  const host = openSetupHost(options, true);
  try {
    for (const change of [{ landmark: true }, { approach: true }, { mode: 'fixed' }, { mode: 'questions' }, { mode: 'commission' }]) {
      expect(() => host.prepare({ ...selection, ...change } as Selection)).toThrow();
    }
    const signal = new AbortController().signal;
    host.prepare(selection); await expect(host.start({ ...selection, landmark: true }, signal)).rejects.toThrow();
    expect(existsSync(join(options.state, 'active'))).toBe(false);
    host.prepare(selection); const child = await host.start(selection, signal); await child.stop();
    expect(readFileSync(join(options.webRoot, 'called'), 'utf8')).toBe('true');
  } finally { host.close(); }
});
it('does not hand back a ready child if the profile changed during startup', async () => {
  const { openSetupHost, options } = await endpoints();
  const webRoot = join(options.webRoot, 'swap'); mkdirSync(webRoot);
  writeFileSync(join(webRoot, 'index.html'), 'fixture');
  const host = openSetupHost({ ...options, webRoot }, true);
  try {
    host.prepare(selection);
    const outcome = await host.start(selection, new AbortController().signal).then(async child => {
      await child.stop(); return 'ready';
    }, () => 'blocked');
    expect(readFileSync(join(webRoot, 'called'), 'utf8')).toBe('true');
    expect(outcome).toBe('blocked');
  } finally { host.close(); }
});
it('refuses mixed IPC or substituted profile, pairing and active generation before runServe', async () => {
  const { worker, options: { state, webRoot } } = await endpoints();
  const binding = { profile: '{}', run: 'b'.repeat(32), code: 'a'.repeat(40) };
  const config = join(state,'profile.json'), pair = join(state,'pair.code'), db = join(state,'player.sqlite');
  for (const [path, value] of [[config, binding.profile], [pair, binding.code], [join(state, 'active'), binding.run]] as const) writeFileSync(path, value, { mode: 0o600 });
  for (const extra of [{ mode:'fixed' }, { mode:'questions', apiKeyFile:'' }, { landmark:true }, { apiKeyFile:'' }, { init:true }, { inventoryOnly:false },
    { binding:undefined }, { binding:{...binding, profile:'{} '} }, { binding:{...binding, run:'a'.repeat(32)} }, { binding:{...binding, code:'b'.repeat(40)} }, { db:join(webRoot,'player.sqlite') }]) {
    const proc = fork(worker, [], { execArgv: [], env: {}, stdio: ['ignore','ignore','ignore','ipc'] });
    try {
      const exit = once(proc, 'exit'); proc.once('message', () => proc.disconnect());
      proc.send({ mode:'inventory', inventoryOnly:true, db, config, webRoot, pair, init:false, binding, ...extra });
      expect(await exit).toEqual([2,null]);expect(existsSync(join(webRoot,'called'))).toBe(false);
    } finally { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); }
  }
});
