import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openPlayerFiles } from '../../src/launcher/player-files.js';
import type { Selection } from '../../src/launcher/player-contract.js';
import { RuntimeOwnershipLock } from '../../src/execution/ownership.js';
import { SQLiteStore } from '../../src/persistence/store.js';
import { commissionLedger } from '../../src/persistence/player-commission.js';

const install = vi.hoisted(() => {
  const names = ['mineflayer', 'minecraft-protocol', 'minecraft-data', 'vec3', 'prismarine-registry'];
  const packages = Object.fromEntries(names.map(name => [`node_modules/${name}`, { version: '1.0.0' }]));
  return { names, bytes: JSON.stringify({ packages, offlineTest: true }) };
});
vi.mock('node:crypto', async load => {
  const actual = await load<typeof import('node:crypto')>();
  return { ...actual, createHash(algorithm: string) {
    const hash = actual.createHash(algorithm), update = hash.update.bind(hash);
    return Object.assign(hash, { update: (data: string | Buffer) => Buffer.isBuffer(data) && data.toString() === install.bytes
      ? { digest: () => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' } : update(data) });
  } };
});
const roots: string[] = [];
const base = realpathSync(tmpdir());
afterEach(() => {
  for (const dir of roots.splice(0)) {
    if (!dir.startsWith(join(base, 'setup-files-')) || realpathSync(dir) !== dir) throw Error('bad fixture');
    rmSync(dir, { recursive: true });
  }
});
const input: Selection = { version: '26.1', auth: 'offline', port: 25565, username: 'Player', world: 'test', mode: 'inventory', approach: false };
function fixture() {
  const dir = mkdtempSync(join(base, 'setup-files-')); roots.push(dir);
  const root = join(dir, 'install'), state = join(dir, 'private'), apiKeyFile = join(dir, 'synthetic');
  mkdirSync(state, { mode: 0o700 }); mkdirSync(root);
  writeFileSync(apiKeyFile, 'dummy-not-a-real-key', { mode: 0o600 });
  writeFileSync(join(root, 'package-lock.json'), install.bytes);
  for (const name of install.names) {
    const pkg = join(root, 'node_modules', name); mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    writeFileSync(join(pkg, 'index.js'), 'throw Error("do not execute")');
  }
  return { root, state, apiKeyFile, port: input.port };
}
function cleanDb(db: string, init: boolean) {
  const owner = new RuntimeOwnershipLock(db); owner.acquire();
  if (init) writeFileSync(db, '', { flag: 'wx', mode: 0o600 });
  const store = new SQLiteStore(db);
  try {
    if (init) commissionLedger(store, owner, { serverProfileId: 'minecraft-26.1-candidate', accountId: 'Player', worldGenerationId: 'test', dimensionId: 'minecraft:overworld' }).initialize();
    store.setRuntimeInterlock('clean');
  } finally { store.close(); owner.release(); }
}
it('does not execute the tree or write before confirmation; detects a changed entrypoint', () => {
  const env = fixture(), files = openPlayerFiles(env);
  const stamp = files.verify(input);
  expect(stamp).toMatch(/^[a-f0-9]{64}$/); expect(files.verify(input)).toBe(stamp);
  writeFileSync(join(env.root, 'node_modules/vec3/index.js'), 'throw Error("changed")');
  expect(() => files.begin(input)).toThrow();
  expect(readdirSync(env.state)).toEqual([]);
  expect(files.verify(input)).not.toBe(stamp);
  writeFileSync(join(env.root, 'package-lock.json'), '{}');
  expect(() => files.verify(input)).toThrow();
  expect(readdirSync(env.state)).toEqual([]);
});
it.each(['inventory', 'questions', 'commission'] as const)('pins %s and rotates only the pairing on clean reopen', mode => {
  const env = fixture(), files = openPlayerFiles(env);
  const selection = { ...input, mode, approach: mode === 'commission' };
  const before = files.verify(selection);
  const first = files.begin(selection);
  expect(first.init).toBe(mode === 'commission');
  expect(first.code).toMatch(/^[a-f0-9]{40}$/);
  expect(readFileSync(first.pair, 'utf8').trim()).toBe(first.code);
  expect(statSync(first.pair).mode & 0o777).toBe(0o600);
  expect(statSync(first.config).mode & 0o777).toBe(0o600);
  const profile = JSON.parse(readFileSync(first.config, 'utf8'));
  expect(profile).toMatchObject({ profile: 'minecraft-26.1-candidate', targetHost: '127.0.0.1', targetPort: 25565,
    allowModelNetwork: mode !== 'inventory', allowMinecraftUpstream: true, candidate: { root: env.root, maxDigs: first.init ? 1 : 0 } });
  expect(JSON.stringify(profile)).not.toContain('dummy');
  cleanDb(first.db, first.init);
  files.end(true); files.close();
  expect(existsSync(first.pair)).toBe(false);
  const snapshot = readdirSync(env.state);
  const next = openPlayerFiles(env);
  expect(next.saved).toEqual(selection);
  expect(next.verify(selection)).not.toBe(before);
  for (const field of [{ username: 'Other' }, { world: 'alt' }, { mode: mode === 'commission' ? 'inventory' : 'commission' }, { approach: !selection.approach }]) {
    expect(() => next.verify({ ...selection, ...field } as Selection)).toThrow();
  }
  expect(readdirSync(env.state)).toEqual(snapshot);
  expect(() => next.begin(selection)).toThrow(); // failed preview invalidates the old one
  next.verify(selection);
  const second = next.begin(selection);
  expect(second.init).toBe(false); expect(second.db).toBe(first.db); expect(second.code).not.toBe(first.code);
  next.end(false); next.close();
  expect(existsSync(second.pair)).toBe(false);
  expect(() => openPlayerFiles(env).verify(selection)).toThrow();
});
it('does not let a stale preview or an ambiguous stop reclaim an active directory', () => {
  const env = fixture(), a = openPlayerFiles(env), b = openPlayerFiles(env);
  a.verify(input); b.verify(input);
  const { pair } = a.begin(input);
  expect(() => b.begin(input)).toThrow(); b.close();
  expect(existsSync(pair)).toBe(true);
  a.close(); expect(existsSync(pair)).toBe(false);
  expect(() => openPlayerFiles(env).verify(input)).toThrow();
});
it('allows another confirmed clean session without changing the saved identity', () => {
  const env = fixture(), files = openPlayerFiles(env);
  for (let i = 0; i < 2; ++i) {
    files.verify(input); const run = files.begin(input); cleanDb(run.db, false); files.end(true);
    expect(files.saved).toEqual(input);
  }
  expect(openPlayerFiles(env).saved).toEqual(input);
});
it('does not treat a model reference as install metadata or private state even for inventory', () => {
  const env = fixture();
  for (const apiKeyFile of [join(env.root, 'package-lock.json'), join(env.state, 'pair.code')]) {
    expect(() => openPlayerFiles({ ...env, apiKeyFile }).verify(input)).toThrow();
  }
});
it('does not accept a stale clean interlock when no child ran on reopen', () => {
  const env = fixture(), files = openPlayerFiles(env);
  files.verify(input); const first = files.begin(input); cleanDb(first.db, false); files.end(true);
  files.verify(input); files.begin(input);
  expect(() => files.end(true)).toThrow();
  expect(() => openPlayerFiles(env)).toThrow();
});
it('rejects even a byte-identical replacement of the durable receipt after preview', () => {
  const env = fixture(), files = openPlayerFiles(env);
  files.verify(input); const first = files.begin(input); cleanDb(first.db, false); files.end(true);
  files.verify(input);
  const receipt = join(env.state, 'stopped.json');
  writeFileSync(receipt, readFileSync(receipt));
  expect(() => files.begin(input)).toThrow();
});
it('does not mark a missing, never started or unclean child as clean', () => {
  const env = fixture(), files = openPlayerFiles(env);
  files.verify(input); const started = files.begin(input);
  const store = new SQLiteStore(started.db); store.setRuntimeInterlock('active'); store.close();
  expect(() => files.end(true)).toThrow(); files.close();
  expect(existsSync(started.pair)).toBe(false);
  expect(() => openPlayerFiles(env).verify(input)).toThrow();
});
it('fails closed on stale clean receipts, changed DB or missing state without recreating anything', () => {
  const env = fixture(), a = openPlayerFiles(env), b = openPlayerFiles(env);
  a.verify(input); b.verify(input);
  const { db } = a.begin(input); cleanDb(db, false); a.end(true);
  expect(() => b.begin(input)).toThrow();
  truncateSync(db, 0);
  expect(() => openPlayerFiles(env).verify(input)).toThrow();
  expect(statSync(db).size).toBe(0);
});
it.each(['active', 'missing-marker', 'wrong-schema', 'empty'] as const)('rechecks a digest-matching %s database on reopen without writes', fault => {
  const env = fixture(), files = openPlayerFiles(env);
  const choice: Selection = { ...input, mode: fault === 'missing-marker' ? 'commission' : 'inventory' };
  files.verify(choice); const { db, init } = files.begin(choice); cleanDb(db, init); files.end(true); files.close();
  if (fault === 'empty') truncateSync(db, 0);
  else {
    const store = new SQLiteStore(db);
    try {
      if (fault === 'active') store.setRuntimeInterlock('active');
      if (fault === 'missing-marker') store.db.exec("DELETE FROM memory_scope WHERE key='player-commission:v1'");
      if (fault === 'wrong-schema') store.db.exec('DELETE FROM schema_migrations WHERE version=9');
    } finally { store.close(); }
  }
  const receipt = join(env.state, 'stopped.json'), row = JSON.parse(readFileSync(receipt, 'utf8'));
  const { dev, ino } = statSync(db);
  const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
  row.database = sha(`${dev}:${ino}:${sha(readFileSync(db))}`);
  writeFileSync(receipt, JSON.stringify(row));
  const snapshot = () => readdirSync(env.state).sort().map(name => [name, sha(readFileSync(join(env.state, name)))]);
  const before = snapshot();
  expect(() => openPlayerFiles(env)).toThrow();
  expect(snapshot()).toEqual(before);
});
it('refuses invalid protocol, identity, authority, model path or untrusted state without side effects', () => {
  const env = fixture();
  for (const changes of [{ version: '26.3' }, { port: 25566 }, { username: 'x' }, { auth: 'microsoft' }, { approach: true }, { mode: 'questions' }, { path: '/tmp' }]) {
    expect(() => openPlayerFiles({ ...env, apiKeyFile: undefined }).verify({ ...input, ...changes } as Selection)).toThrow();
  }
  expect(readdirSync(env.state)).toEqual([]);
  chmodSync(env.state, 0o755); expect(() => openPlayerFiles(env).verify(input)).toThrow();
  chmodSync(env.state, 0o700); linkSync(env.apiKeyFile, join(env.state, 'extra'));
  expect(() => openPlayerFiles(env).verify(input)).toThrow();
  symlinkSync(env.root, env.root + '-link');
  expect(() => openPlayerFiles({ ...env, root: env.root + '-link' }).verify(input)).toThrow();
});
