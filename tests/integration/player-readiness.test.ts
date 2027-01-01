import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { playerReadiness } from '../../src/launcher/player-readiness.js';
import { openPlayerFiles } from '../../src/launcher/player-files.js';
import * as launchFiles from '../../src/launcher/player-files.js';
import { SQLiteStore } from '../../src/persistence/store.js';

const tree = vi.hoisted(() => {
  const names = ['mineflayer','minecraft-protocol','minecraft-data','vec3','prismarine-registry'];
  const packages = Object.fromEntries(names.map(name => [`node_modules/${name}`, { version: '1.0.0' }]));
  return { names, lock: JSON.stringify({ packages, readinessTest: true }), read: vi.fn() };
});
vi.mock('node:fs', async load => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, readFileSync(...args: Parameters<typeof fs.readFileSync>) {
    tree.read(args[0]); return fs.readFileSync(...args);
  } };
});
vi.mock('node:crypto', async load => {
  const actual = await load<typeof import('node:crypto')>();
  return { ...actual, createHash(algorithm: string) {
    const hash = actual.createHash(algorithm), update = hash.update.bind(hash);
    return Object.assign(hash, { update: (data: string | Buffer) => Buffer.isBuffer(data) && data.toString() === tree.lock
      ? { digest: () => '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164' } : update(data) });
  } };
});
const temp = realpathSync(tmpdir()), dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks(); tree.read.mockReset();
  for (const dir of dirs.splice(0)) {
    if (realpathSync(dir) !== dir || !dir.startsWith(join(temp, 'readiness-fixture-'))) throw Error('unsafe fixture');
    rmSync(dir, { recursive: true });
  }
});
function fixture() {
  const dir = mkdtempSync(join(temp, 'readiness-fixture-')); dirs.push(dir);
  const state = join(dir, 'private'), root = join(dir, 'candidate'), apiKeyFile = join(dir, 'dummy');
  mkdirSync(state, { mode: 0o700 }); mkdirSync(root);
  writeFileSync(apiKeyFile, 'never-read-this', { mode: 0o600 });
  writeFileSync(join(root, 'package-lock.json'), tree.lock);
  for (const name of tree.names) {
    const pkg = join(root, 'node_modules', name); mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    writeFileSync(join(pkg, 'index.js'), 'throw Error("entry-executed")');
  }
  return { state, root, port: 25565, apiKeyFile };
}
function snapshot(state: string) {
  return readdirSync(state).sort().map(name => {
    const file = join(state, name);
    return [name, statSync(file).mtimeMs, createHash('sha256').update(readFileSync(file)).digest('hex')];
  });
}
function saved(env: ReturnType<typeof fixture>, stop: boolean) {
  const files = openPlayerFiles(env);
  const choices = { version: '26.1', auth: 'offline', username: 'PrivateActor', world: 'PrivateWorld', mode: 'questions', approach: false, port: env.port } as const;
  files.verify(choices); const { db } = files.begin(choices);
  const store = new SQLiteStore(db); store.setRuntimeInterlock('clean'); store.close();
  files.end(stop); files.close();
}
const report = (reason: string) => ({ scope: 'offline-only', launchAuthorized: false, reason });
it('does not treat an offline check as authorization, return identifiers, read key bytes, or write to either new or saved state', () => {
  const env = fixture();
  expect(playerReadiness({ ...env, apiKeyFile: undefined })).toEqual(report('local-checks-passed'));
  expect(readdirSync(env.state)).toEqual([]);
  saved(env, true); const before = snapshot(env.state);
  expect(playerReadiness(env)).toEqual(report('local-checks-passed'));
  expect(playerReadiness({ ...env, apiKeyFile: undefined })).toEqual(report('model-reference-required'));
  expect(playerReadiness({ ...env, port: 12345 })).toEqual(report('state-rejected'));
  expect(snapshot(env.state)).toEqual(before);
  expect(tree.read).not.toHaveBeenCalledWith(env.apiKeyFile);
});
it('does not ask for a model reference from a duplicate-key receipt', () => {
  const env = fixture(); saved(env, true);
  const path = join(env.state, 'stopped.json');
  const raw = readFileSync(path, 'utf8');
  writeFileSync(path, raw.replace('"mode":', '"mode":"inventory","mode":'));
  expect(playerReadiness({ ...env, apiKeyFile: undefined })).toEqual(report('state-rejected'));
});
it('distinguishes a stale owner from unknown or rejected private state without recovery', () => {
  const env = fixture(); saved(env, false); const before = snapshot(env.state);
  expect(playerReadiness({ ...env, apiKeyFile: undefined })).toEqual(report('stop-unconfirmed'));
  expect(snapshot(env.state)).toEqual(before);
  const other = fixture(); writeFileSync(join(other.state, 'stopped.json'), '{"saved":{"mode":"commission"}}', { mode: 0o600 });
  expect(playerReadiness({ ...other, apiKeyFile: undefined })).toEqual(report('state-rejected'));
});
it('does not follow model aliases or inspect an unsafe state root', () => {
  const env = fixture();
  const alias = env.apiKeyFile + '-alias'; symlinkSync(env.apiKeyFile, alias);
  expect(playerReadiness({ ...env, apiKeyFile: alias })).toEqual(report('model-reference-invalid'));
  expect(playerReadiness({ ...env, apiKeyFile: join(env.root, 'package-lock.json') })).toEqual(report('model-reference-invalid'));
  chmodSync(env.state, 0o755);
  expect(playerReadiness(env)).toEqual(report('private-state-required'));
  expect(playerReadiness({ ...env, state: env.state + '-missing' })).toEqual(report('private-state-required'));
  expect(tree.read).not.toHaveBeenCalled();
});
it('maps lock drift, untrusted directories and broken dependency metadata to the install gate only', () => {
  const env = fixture();
  chmodSync(env.root, 0o777); expect(playerReadiness(env)).toEqual(report('install-unverified'));
  chmodSync(env.root, 0o700);
  writeFileSync(join(env.root, 'node_modules/vec3/package.json'), 'private-error');
  expect(playerReadiness(env)).toEqual(report('install-unverified'));
  writeFileSync(join(env.root, 'package-lock.json'), '{}');
  expect(playerReadiness(env)).toEqual(report('install-unverified'));
  expect(readdirSync(env.state)).toEqual([]);
});
it('rejects invalid and exceptional inputs without interpreting arbitrary messages', () => {
  const env = fixture();
  for (const extra of [{ port: 0 }, { root: 'relative' }, { version: '26.3' }, { host: '127.0.0.1' }, { apiKey: 'not-accepted' }]) {
    expect(playerReadiness({ ...env, ...extra })).toEqual(report('invalid-options'));
  }
  const trapped = new Proxy(env, { ownKeys() { throw Error('secret path and fake stop-unconfirmed'); } });
  expect(playerReadiness(trapped)).toEqual(report('unknown'));
  expect(tree.read).not.toHaveBeenCalled();
});
it('diagnoses unsupported hosts before file access', () => {
  const env = fixture(), actual = process;
  vi.stubGlobal('process', Object.create(actual, { platform: { value: 'darwin' } }));
  expect(playerReadiness(env)).toEqual(report('linux-required'));
  vi.stubGlobal('process', Object.create(actual, { versions: { value: { node: '24.0.0' } } }));
  expect(playerReadiness(env)).toEqual(report('node22-required'));
  expect(tree.read).not.toHaveBeenCalled();
});
it('never grants authority, never starts, and rejects an unrecognized verifier result', () => {
  const env = fixture(), host = openPlayerFiles(env);
  const verify = vi.spyOn(host, 'verify').mockReturnValue('launch-authorized');
  const begin = vi.spyOn(host, 'begin'), close = vi.spyOn(host, 'close');
  vi.spyOn(launchFiles, 'openPlayerFiles').mockReturnValueOnce(host);
  expect(playerReadiness(env)).toEqual(report('unknown'));
  expect(verify).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  expect(begin).not.toHaveBeenCalled(); expect(readdirSync(env.state)).toEqual([]);
});
it('does not blame the installation for a stop interlock that appears between open and verify', () => {
  const env = fixture(), host = openPlayerFiles(env);
  vi.spyOn(launchFiles, 'openPlayerFiles').mockImplementationOnce(() => {
    writeFileSync(join(env.state, 'active'), 'synthetic', { mode: 0o600 });
    return host;
  });
  expect(playerReadiness(env)).toEqual(report('stop-unconfirmed'));
  expect(readdirSync(env.state)).toEqual(['active']);
});
