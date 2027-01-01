import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import ts from 'typescript';
import Database from 'better-sqlite3';
import { createSetupController } from '../../src/launcher/player-controller.js';
import type { Selection, SetupHost } from '../../src/launcher/player-contract.js';
import { openPlayerFiles } from '../../src/launcher/player-files.js';
import { commissionLedger } from '../../src/persistence/player-commission.js';
import { SQLiteStore } from '../../src/persistence/store.js';
import { RuntimeOwnershipLock } from '../../src/execution/ownership.js';

const fixed: Selection = { version: '26.1', auth: 'offline', username: 'Fixture', world: 'test', mode: 'fixed', approach: true, port: 35578 };
function wizard(modelAvailable: boolean, saved?: Selection) {
  const host: SetupHost = { port: fixed.port, modelAvailable, saved, prepare: vi.fn(() => 'static'),
    start: vi.fn(async () => ({ url: 'http://127.0.0.1:43321', code: 'b'.repeat(40), exited: new Promise<void>(() => {}), stop: async () => {} })) };
  return { host, ctl: createSetupController(host) };
}
it('requires a separate explicit selection, locks it and never downgrades another mode', async () => {
  const { host, ctl } = wizard(false);
  for (const change of [{ apiKeyFile: undefined }, { landmark: true }, { mode: 'commission' }, { mode: 'questions', approach: false }]) {
    expect(() => ctl.preview({ ...fixed, ...change })).toThrow();
  }
  expect(host.prepare).not.toHaveBeenCalled();
  const pending = ctl.preview(fixed).preview!;
  pending.selection.mode = 'inventory';
  expect((await ctl.start(pending.ticket)).saved).toEqual(fixed);
  expect(host.start).toHaveBeenCalledWith(fixed, expect.any(AbortSignal));
  await ctl.stop();
  expect(() => ctl.preview({ ...fixed, mode: 'inventory', approach: false })).toThrow();
  expect(() => wizard(true).ctl.preview(fixed)).toThrow();
  expect(wizard(true, fixed).ctl.status().phase).toBe('blocked');
  expect(wizard(false, { ...fixed, mode: 'commission' }).ctl.status().phase).toBe('blocked');
});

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
const dirs: string[] = [], prefix = join(realpathSync(tmpdir()), 'fixed-launch-');
afterEach(() => { for (const dir of dirs.splice(0)) {
  if (!dir.startsWith(prefix) || realpathSync(dir) !== dir) throw Error('bad test path');
  rmSync(dir, { recursive: true });
} });
function fixture() {
  const dir = mkdtempSync(prefix); dirs.push(dir);
  const root = join(dir, 'install'), state = join(dir, 'private');
  mkdirSync(state, { mode: 0o700 }); mkdirSync(root);
  writeFileSync(join(root, 'package-lock.json'), install.bytes);
  for (const name of install.names) {
    const pkg = join(root, 'node_modules', name); mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    writeFileSync(join(pkg, 'index.js'), 'throw Error("unexpected execution")');
  }
  return { root, state, port: fixed.port };
}
const fixedKey = 'player-commission:fixed:v1', modelKey = 'player-commission:v1';
function cleanDB(path: string, mode?: 'fixed') {
  const owner = new RuntimeOwnershipLock(path);owner.acquire();
  try {
    writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
    const store = new SQLiteStore(path);
    try {
      commissionLedger(store, owner, { serverProfileId:'minecraft-26.1-candidate', accountId:fixed.username,
        worldGenerationId:fixed.world, dimensionId:'minecraft:overworld' }, mode).initialize();
      store.setRuntimeInterlock('clean');
    } finally { store.close(); }
  } finally { owner.release(); }
}
function syntheticDB(path: string, keys: string[]) {
  writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
  const db = new Database(path);
  try {
    db.pragma('journal_mode=WAL');
    db.exec(`CREATE TABLE schema_migrations(version INTEGER); INSERT INTO schema_migrations VALUES (1),(2),(3),(4),(5),(6),(7),(8),(9);
      CREATE TABLE runtime_control_interlock(id INTEGER,status TEXT); INSERT INTO runtime_control_interlock VALUES (1,'clean');
      CREATE TABLE memory_scope(key TEXT PRIMARY KEY,value TEXT);`);
    for (const key of keys) db.prepare('INSERT INTO memory_scope VALUES (?,?)').run(key, JSON.stringify({ version: 1, mode: 'fixed', state: 'ready' }));
  } finally { db.close(); }
}
it('creates only the offline action profile, no model reference; clean reopen never reinitializes', () => {
  const env = fixture();
  const dummy = join(env.root, '..', 'dummy');writeFileSync(dummy, 'synthetic', { mode: 0o600 });
  for (const apiKeyFile of [undefined, '', realpathSync(dummy)]) expect(() => openPlayerFiles({ ...env, apiKeyFile }).verify(fixed)).toThrow();
  const host = openPlayerFiles(env);host.verify(fixed);const first = host.begin(fixed);
  expect(first.init).toBe(true);expect(existsSync(first.db)).toBe(false);
  expect(first.binding?.profile === readFileSync(first.config, 'utf8')).toBe(true);
  expect(first.binding?.run === readFileSync(join(env.state, 'active'), 'utf8')).toBe(true);
  expect(first.binding?.code === first.code).toBe(true);
  expect(JSON.parse(readFileSync(first.config, 'utf8'))).toStrictEqual({ profile:'minecraft-26.1-candidate', targetHost:'127.0.0.1', targetPort:fixed.port,
    allowMinecraftUpstream:true, allowModelNetwork:false, candidate:{ root:env.root, username:fixed.username, world:fixed.world, maxDigs:1, materials:['dirt','grass_block'], allowApproach:true } });
  cleanDB(first.db, 'fixed');host.end(true);host.close();
  expect(() => openPlayerFiles({ ...env, apiKeyFile: realpathSync(dummy) })).toThrow();
  const next = openPlayerFiles(env);expect(next.saved).toStrictEqual(fixed);
  expect(() => next.verify({ ...fixed, mode:'inventory', approach:false })).toThrow();
  next.verify(fixed);const second = next.begin(fixed);expect(second.init).toBe(false);
  expect(second.binding?.profile === first.binding?.profile && second.binding?.run !== first.binding?.run && second.binding?.code !== first.binding?.code).toBe(true);next.close();
});
it.each(['fixed','commission'] as const)('rejects renaming the other mode marker into %s', mode => {
  const env = fixture(), apiKeyFile = join(env.state, '..', 'reference');
  writeFileSync(apiKeyFile, 'synthetic', { mode: 0o600 });
  const host = openPlayerFiles(mode === 'fixed' ? env : { ...env, apiKeyFile:realpathSync(apiKeyFile) });
  const input = { ...fixed, mode };host.verify(input);const first = host.begin(input);
  cleanDB(first.db, mode === 'fixed' ? undefined : 'fixed');
  const db = new Database(first.db);
  try {
    db.prepare('UPDATE memory_scope SET key=? WHERE key=?').run(...(mode === 'fixed' ? [fixedKey,modelKey] : [modelKey,fixedKey]));
  } finally { db.close(); }
  expect(() => host.end(true)).toThrow();expect(existsSync(join(env.state, 'active'))).toBe(true);
});
it.each([[], [modelKey], [modelKey, fixedKey], ['player-commission:fixed:v2']].map(keys => ({ keys })))('does not clean a mismatched marker: $keys', ({ keys }) => {
  const env = fixture(), host = openPlayerFiles(env);host.verify(fixed);const first = host.begin(fixed);
  syntheticDB(first.db, keys);expect(() => host.end(true)).toThrow();expect(() => openPlayerFiles(env)).toThrow();
});

it('forks only a synthetic CLI; exact fixed arguments, startup document and malformed IPC', async () => {
  const { state } = fixture();
  for (const part of ['launcher','cli']) mkdirSync(join(state,part));
  writeFileSync(join(state,'package.json'),'{"type":"module"}');
  const path = join(state,'launcher/player-worker.js');
  const src = readFileSync(new URL('../../src/launcher/player-worker.ts',import.meta.url),'utf8');
  writeFileSync(path, ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
  writeFileSync(join(state,'cli/main.js'),`
    import {writeFileSync} from 'node:fs';
    export function buildServeStartupDocument(s){
      if(!s.fixed||!s.playerCommission||s.playerInventory||s.playerReadonly||s.config.allowModelNetwork!==false)throw Error();
      return JSON.stringify({listening:s.url,fixed:true});
    }
    export async function runServe(o,h){
      writeFileSync(o.webRoot+'/called',JSON.stringify([Object.keys(o).sort(),Object.keys(h).sort(),h.fixed,h.inventory,o.initPlayerCommission,
        h.binding?.run==='b'.repeat(32)&&h.binding?.profile==='{}'&&h.binding?.code==='a'.repeat(40)]));
      await new Promise(resolve=>{process.once('SIGTERM',resolve);h.ready(JSON.stringify({listening:'http://127.0.0.1:41111',fixed:true}))});
    }`);
  const pair = join(state,'pair.code'), config = join(state,'profile.json'), db = join(state,'player.sqlite');
  const binding = { profile: '{}', run: 'b'.repeat(32), code: 'a'.repeat(40) };
  for (const [name, value] of [['pair.code', binding.code], ['profile.json', binding.profile], ['active', binding.run]] as const) {
    writeFileSync(join(state, name), value, { mode: 0o600 });
  }
  for (const extra of [{binding:undefined}, {binding:{...binding,profile:'{} '}}, {binding:{...binding,run:'c'.repeat(32)}},
    {binding:{...binding,code:'c'.repeat(40)}}, {binding:{...binding,apiKeyFile:''}}, {binding:{...binding,profile:''}},
    {db:join(state,'cli/player.sqlite')}, {config:join(state,'other')}, {pair:join(state,'cli/pair.code')},
    {apiKeyFile:''},{apiKeyFile:'synthetic'},{landmark:true},{fixed:true},
    {mode:'commission',apiKeyFile:'synthetic',fixed:true}, {mode:'inventory',init:false,fixed:true}, {}]) {
    const p = fork(path,[],{execArgv:[],env:{},stdio:['ignore','ignore','ignore','ipc']});
    try {
      const exit = once(p,'exit');p.once('message',()=>p.send('stop'));
      p.send({mode:'fixed',db,config,webRoot:state,pair,init:true,binding,...extra});
      if (Object.keys(extra).length) { expect(await exit).toEqual([2,null]);expect(existsSync(join(state,'called'))).toBe(false); }
      else {
        expect(await exit).toEqual([0,null]);
        expect(JSON.parse(readFileSync(join(state,'called'),'utf8'))).toEqual([['db','config','webRoot','port','host','profile','pairing','playerCommission','initPlayerCommission','pairCodeFile'].sort(),['binding','fixed','inventory','ready'],true,false,true,true]);
      }
    } finally { if (p.exitCode===null && p.signalCode===null) p.kill('SIGKILL'); }
  }
});
