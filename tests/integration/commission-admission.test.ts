import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMinecraftRuntime, createRuntime } from '../../src/execution/factory.js';
import { SQLiteStore } from '../../src/persistence/store.js';
import { createControlServer } from '../../src/server/index.js';
import { main, runServe } from '../../src/cli/main.js';
import { minecraftProfile } from '../../src/adapters/minecraft/candidate.js';

// Only replace the external game connection. The real CLI, lock, store and server admission run locally.
const login = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => { throw new Error('fixture-login-stop'); }));
vi.mock('../../src/adapters/minecraft/candidate.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/adapters/minecraft/candidate.js')>(), connectMinecraft: login,
}));
let dir: string, db: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'commission-admit-')); db = join(dir, 'store'); login.mockClear();
  vi.stubEnv('MINECRAFT_AGENT_CLI_TOKEN', undefined);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const webRoot = join(dir, 'web'), apiKeyFile = join(dir, 'sample'), pairCodeFile = join(dir, 'pair'), config = join(dir, 'config');
  mkdirSync(webRoot); writeFileSync(join(webRoot, 'index.html'), 'offline');
  writeFileSync(apiKeyFile, 'test-only-value', { mode: 0o600 }); writeFileSync(pairCodeFile, 'local-pair', { mode: 0o600 });
  const profile = { profile: minecraftProfile, targetHost: '127.0.0.1', targetPort: 25565, allowMinecraftUpstream: true, allowModelNetwork: true,
    candidate: { root: dir, username: 'offline', world: 'fixture', maxDigs: 1, materials: ['grass_block','dirt'], allowApproach: true } };
  writeFileSync(config, JSON.stringify(profile), { mode: 0o600 });
  return { db, playerCommission: true, initPlayerCommission: true, webRoot, apiKeyFile, pairCodeFile, config };
}

it('refuses even a damaged commission marker before ordinary startup or login', async () => {
  const store = new SQLiteStore(db);
  store.db.prepare('INSERT INTO memory_scope(key,value) VALUES (?,?)').run('player-commission:broken','not-json'); store.close();
  await expect(createMinecraftRuntime({ db }, login)).rejects.not.toThrow('fixture-login-stop');
  expect(login).not.toHaveBeenCalled();
  expect(() => createRuntime({ db })).toThrow();
});

it('does not silently treat a forged commission option as an ordinary server', async () => {
  const runtime = createRuntime();
  try {
    expect(() => createControlServer(runtime, { playerCommission: { port: {} as never, config: {} as never } })).toThrow('player-commission-configuration-invalid');
  } finally { await runtime.close(); }
});

it('reserves only once before login, passes the code-only binding, and checks restart identity', async () => {
  const options = fixture();
  await expect(runServe(options)).rejects.toThrow('fixture-login-stop');
  expect(statSync(db).mode & 0o777).toBe(0o600);
  expect(login).toHaveBeenCalledWith(expect.objectContaining({ maxDigs: 1, allowApproach: true }), { kind: 'commission', bind: expect.any(Function) });
  await expect(runServe(options)).rejects.toThrow();
  expect(login).toHaveBeenCalledTimes(1);
  await expect(runServe({ ...options, initPlayerCommission: false })).rejects.toThrow('fixture-login-stop');
  expect(login).toHaveBeenCalledTimes(2);
  await expect(createMinecraftRuntime({ db }, login)).rejects.toThrow();
  expect(login).toHaveBeenCalledTimes(2);
});

it('rejects mixed modes and unsafe aliases without opening the candidate', async () => {
  const options = fixture();
  for (const change of [{playerCommission:false}, {playerReadonly:true}, {pairCodeFile:undefined}, {pairCodeFile:options.apiKeyFile},
    {cliBearer:'forbidden'}, {provider:'openai'}, {allowedOrigin:'http://localhost'}, {initPlayerCommission:false}, {db: join(options.webRoot, 'db')}]) {
    await expect(runServe({ ...options, ...change })).rejects.toThrow();
  }
  for (const suffix of ['-wal','-shm','-journal']) {
    const file = db + suffix; writeFileSync(file, 'orphan'); await expect(runServe(options)).rejects.toThrow();
    expect(existsSync(db)).toBe(false); rmSync(file);
  }
  symlinkSync(dir, join(dir,'alias'));
  await expect(runServe({ ...options, db: join(dir,'alias','store') })).rejects.toThrow();
  expect(existsSync(db)).toBe(false); expect(login).not.toHaveBeenCalled();
});

it('requires an explicit mode for the initialization CLI switch', async () => {
  await expect(main(['node','main','serve','--init-player-commission'])).rejects.toThrow('player-commission-configuration-invalid');
});

it('rejects duplicate CLI mode, path and host options rather than taking the last value', async () => {
  const { config, webRoot, pairCodeFile, apiKeyFile } = fixture();
  const args = ['node','main','serve','--player-commission','--init-player-commission','--config',config,'--db',db,
    '--web-root',webRoot,'--api-key-file',apiKeyFile,'--pair-code-file',pairCodeFile];
  for (const extra of [['--player-commission'], ['--db='+db], ['--host=0.0.0.0','--host','127.0.0.1']]) {
    await expect(main([...args,...extra])).rejects.toThrow('player-commission-configuration-invalid');
  }
  expect(login).not.toHaveBeenCalled(); expect(existsSync(db)).toBe(false);
  await expect(main(args)).rejects.toThrow('fixture-login-stop'); expect(login).toHaveBeenCalledOnce();
});

it('does not reach login for a mismatched account or an unclean runtime interlock', async () => {
  const options = fixture();
  await expect(runServe(options)).rejects.toThrow('fixture-login-stop');
  const args = { ...options, initPlayerCommission: false };
  const config = JSON.parse((await import('node:fs')).readFileSync(options.config,'utf8'));
  config.candidate.username = 'someone_else';
  writeFileSync(options.config, JSON.stringify(config));
  await expect(runServe(args)).rejects.toThrow();
  expect(login).toHaveBeenCalledOnce();
  config.candidate.username = 'offline';
  writeFileSync(options.config, JSON.stringify(config));
  const store = new SQLiteStore(db);
  store.setRuntimeInterlock('active'); store.close();
  await expect(runServe(args)).rejects.toThrow();
  expect(login).toHaveBeenCalledOnce();
});

it('rejects identical file contents, not only a path alias, for the pairing and model fixtures', async () => {
  const options = fixture();
  writeFileSync(options.pairCodeFile, 'test-only-value');
  await expect(runServe(options)).rejects.toThrow();
  expect(login).not.toHaveBeenCalled();
});

it('never initializes a commission under another database’s sidecar or ownership filename', async () => {
  const options = fixture();
  for (const suffix of ['-wal','-shm','-journal','.owner.lock']) {
    await expect(runServe({...options, db:db + suffix})).rejects.toThrow();
    expect(existsSync(db + suffix)).toBe(false);
  }
  expect(login).not.toHaveBeenCalled();
});
