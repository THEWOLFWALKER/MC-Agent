import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stoppedPlayerCommission } from '../../src/launcher/player-files.js';
import { commissionLedger } from '../../src/persistence/player-commission.js';
import { RuntimeOwnershipLock } from '../../src/execution/ownership.js';
import { SQLiteStore } from '../../src/persistence/store.js';

const race = vi.hoisted(() => ({ during: undefined as (() => void) | undefined }));
vi.mock('../../src/persistence/player-commission.js', async load => {
  const ledger = await load<typeof import('../../src/persistence/player-commission.js')>();
  return { ...ledger, stoppedCommissionState(...args: Parameters<typeof ledger.stoppedCommissionState>) {
    const result = ledger.stoppedCommissionState(...args);
    race.during?.();
    return result;
  } };
});
const prefix = join(realpathSync(tmpdir()), 'stopped-commission-');
const owned: string[] = [];
afterEach(() => {
  race.during = undefined;
  for (const dir of owned.splice(0)) {
    if (!dir.startsWith(prefix) || realpathSync(dir) !== dir) throw Error('unexpected temporary path');
    rmSync(dir, { recursive: true });
  }
});
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function fixture(mode: 'fixed' | 'commission' = 'fixed', claimed = false) {
  const dir = mkdtempSync(prefix); owned.push(dir);
  const state = join(dir, 'private'), root = join(dir, 'missing-install'), port = 35578;
  mkdirSync(state, { mode: 0o700 });
  const db = join(state, 'player.sqlite'), config = join(state, 'profile.json'), stopped = join(state, 'stopped.json');
  const saved = { version: '26.1', auth: 'offline', port, username: 'Offline', world: 'test', mode, approach: true };
  const profile = { profile: 'minecraft-26.1-candidate', targetHost: '127.0.0.1', targetPort: port,
    allowMinecraftUpstream: true, allowModelNetwork: mode === 'commission', candidate: { root, username: saved.username,
      world: saved.world, maxDigs: 1, materials: ['dirt','grass_block'], allowApproach: saved.approach } };
  const owner = new RuntimeOwnershipLock(db);owner.acquire();
  try {
    writeFileSync(db, '', { mode: 0o600, flag: 'wx' });
    const store = new SQLiteStore(db);
    try {
      const ledger = commissionLedger(store, owner, { serverProfileId: profile.profile, accountId: saved.username,
        worldGenerationId: saved.world, dimensionId: 'minecraft:overworld' }, mode === 'fixed' ? 'fixed' : undefined);
      ledger.initialize();
      if (claimed) ledger.claimModel('00000000-0000-4000-8000-000000000001');
      store.setRuntimeInterlock('clean');
    } finally { store.close(); }
  } finally { owner.release(); }
  const s = statSync(db);
  const receipt = { v: 1, saved, run: 'a'.repeat(32), database: sha(`${s.dev}:${s.ino}:${sha(readFileSync(db))}`) };
  writeFileSync(stopped, JSON.stringify(receipt), { mode: 0o600 });
  writeFileSync(config, JSON.stringify(profile), { mode: 0o600 });
  return { dir, root, state, port, db, config, stopped, profile, receipt, read: () => stoppedPlayerCommission(root, state, port) };
}
function snapshot(dir: string) {
  return readdirSync(dir).sort().map(name => {
    const path = join(dir, name), s = statSync(path, { bigint: true });
    return [name, s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs, sha(readFileSync(path))];
  });
}
it.each(['fixed','commission'] as const)('checks a stopped %s snapshot without install, key, mutation or sidecars', mode => {
  const f = fixture(mode), before = snapshot(f.state);
  expect(f.read()).toBe('unclaimed'); expect(f.read()).toBe('unclaimed');
  expect(snapshot(f.state)).toEqual(before);expect(existsSync(f.root)).toBe(false);
});
it('never turns a spent model claim into unclaimed', () => {
  expect(fixture('commission', true).read()).toBe('unknown');
});
it('rejects mismatched target, noncanonical paths, aliases and any extra argument', () => {
  const { dir, root, state, port } = fixture();
  for (const other of [root + 'x', root + '/', 'relative', state, dir, join(state,'child')]) {
    expect(() => stoppedPlayerCommission(other, state, port)).toThrow();
  }
  expect(() => stoppedPlayerCommission(root, state, port + 1)).toThrow();
  expect(() => Reflect.apply(stoppedPlayerCommission, undefined, [root, state, port, undefined])).toThrow();
  const alias = join(dir, 'alias');symlinkSync(state, alias);
  expect(() => stoppedPlayerCommission(root, alias, port)).toThrow();
});
it.each(['active', 'pair.code', 'player.sqlite-wal', 'player.sqlite-shm', 'extra'])('rejects sidecar %s without cleanup', name => {
  const f = fixture();writeFileSync(join(f.state,name), 'synthetic');const before = snapshot(f.state);
  expect(f.read).toThrow();expect(snapshot(f.state)).toEqual(before);
});
it.each(['mode','root','bytes','duplicate','digest','scope','inode','hardlink','symlink','oversize','directory','permissions','db-bytes'])('rejects %s mismatch', fault => {
  const f = fixture();const other = join(f.dir,'other');
  if (fault === 'mode') writeFileSync(f.stopped, JSON.stringify({ ...f.receipt, saved: { ...f.receipt.saved, mode:'inventory' } }));
  if (fault === 'root') writeFileSync(f.config, JSON.stringify({ ...f.profile, candidate: { ...f.profile.candidate, root: other } }));
  if (fault === 'bytes') writeFileSync(f.config, JSON.stringify(f.profile) + '\n');
  if (fault === 'duplicate') writeFileSync(f.stopped, JSON.stringify(f.receipt).replace('{','{"v":1,'));
  if (fault === 'digest') writeFileSync(f.stopped, JSON.stringify({ ...f.receipt, database:'0'.repeat(64) }));
  if (fault === 'scope') {
    f.receipt.saved.world = f.profile.candidate.world = 'other';
    writeFileSync(f.config, JSON.stringify(f.profile)); writeFileSync(f.stopped, JSON.stringify(f.receipt));
  }
  if (fault === 'inode') { renameSync(f.db,other);copyFileSync(other,f.db); }
  if (fault === 'hardlink') linkSync(f.config,other);
  if (fault === 'symlink') { renameSync(f.config,other);symlinkSync(other,f.config); }
  if (fault === 'oversize') truncateSync(f.db, 64 * 1024 * 1024 + 1);
  if (fault === 'directory') chmodSync(f.state, 0o755);
  if (fault === 'permissions') chmodSync(f.stopped, 0o644);
  if (fault === 'db-bytes') writeFileSync(f.db, Buffer.alloc(100));
  expect(f.read).toThrow();
});
it.each(['overwrite','dir-aba','replace','directory-swap'])('rejects %s while the in-memory ledger is checked', fault => {
  const f = fixture(); let fired = false;
  // Snapshot, not a continuous stop guarantee. A same-tick transient active file can
  // disappear with identical metadata. This ABA case tests an observable mtime change.
  for (const path of [f.config, f.state]) utimesSync(path, 1, 1);
  race.during = () => {
    fired = true;
    if (fault === 'overwrite') writeFileSync(f.config, JSON.stringify(f.profile));
    if (fault === 'dir-aba') { const active = join(f.state, 'active');writeFileSync(active, 'dummy');renameSync(active,join(f.dir,'retired')); }
    if (fault === 'replace') { renameSync(f.stopped, join(f.dir, 'retired'));writeFileSync(f.stopped, JSON.stringify(f.receipt), { mode:0o600 }); }
    if (fault === 'directory-swap') { renameSync(f.state, join(f.dir, 'old'));mkdirSync(f.state, { mode: 0o700 }); }
  };
  expect(f.read).toThrow();expect(fired).toBe(true);
});
