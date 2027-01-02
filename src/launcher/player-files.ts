import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import type { Selection } from './player-contract.js';
import { assertCommissionMarker, stoppedCommissionState } from '../persistence/player-commission.js';

type Options = { root: string; state: string; port: number; apiKeyFile?: string };
const selection = z.object({ version: z.literal('26.1'), auth: z.literal('offline'), port: z.number().int().min(1024).max(65535),
  username: z.string().regex(/^[a-zA-Z0-9_]{3,16}$/), world: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
  mode: z.enum(['inventory', 'questions', 'commission', 'fixed']), approach: z.boolean() }).strict();
const commissioned = (mode: Selection['mode']) => mode === 'commission' || mode === 'fixed';
const cleanRecord = z.object({ v: z.literal(1), saved: selection, run: z.string().regex(/^[a-f0-9]{32}$/),
  database: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function check(ok: unknown): asserts ok { if (!ok) throw Error('player-setup-unavailable'); }
const uid = process.getuid?.();
const stamp = (file: string) => {
  const s = lstatSync(file, { bigint: true });
  return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':');
};
function directories(dir: string, privateTree: boolean) {
  check(dir === resolve(dir) && dir !== '/' && realpathSync.native(dir) === dir);
  for (let at = dir; ; at = dirname(at)) {
    const s = lstatSync(at);
    const sticky = at !== dir && s.uid === 0 && (s.mode & 0o1000);
    check(s.isDirectory() && (s.uid === uid || s.uid === 0) && (!(s.mode & 0o022) || sticky));
    if (privateTree) check(!lstatSync(join(at, '.git'), { throwIfNoEntry: false }));
    if (at === '/') break;
  }
}
function fileInfo(file: string, limit: number, access: 'private' | 'install' | 'key' = 'private') {
  const s = lstatSync(file);
  check(s.isFile() && s.nlink === 1 && s.size <= limit && realpathSync.native(file) === file);
  if (access === 'install') check((s.uid === uid || s.uid === 0) && !(s.mode & 0o022));
  else check(s.uid === uid && ((s.mode & 0o7777) === 0o600 || access === 'key' && (s.mode & 0o7777) === 0o400));
  return s;
}
function installed(root: string) {
  directories(root, false);
  const parts = [root, stamp(root)];
  function inspect(file: string) {
    check(file.startsWith(root + '/'));
    fileInfo(file, 8 * 1024 * 1024, 'install');
    for (let parent = dirname(file); parent !== root; parent = dirname(parent)) {
      const s = lstatSync(parent);
      check(s.isDirectory() && (s.uid === uid || s.uid === 0) && !(s.mode & 0o022));
    }
    const bytes = readFileSync(file);
    parts.push(file, stamp(file), sha(bytes));
    return bytes;
  }
  const lock = inspect(join(root, 'package-lock.json'));
  // Same pin as candidate.loadCandidate; resolve entrypoints but never require them.
  check(sha(lock) === '48935d8e42101d977a0ce21d25d308df5f67af9817eaedaa1e7dff6ee3815164');
  const packages: Record<string, { version: string }> = JSON.parse(lock.toString()).packages;
  for (const [name, spec] of Object.entries(packages)) if (name) {
    const manifest = inspect(join(root, name, 'package.json'));
    check(!!spec.version && JSON.parse(manifest.toString()).version === spec.version);
  }
  const loader = createRequire(join(root, 'node_modules/mineflayer/package.json'));
  for (const name of ['mineflayer', 'minecraft-protocol', 'minecraft-data', 'vec3', 'prismarine-registry']) {
    const packageDir = `node_modules/${name}`;
    const entry = loader.resolve(name);
    check(packages[packageDir] && entry.startsWith(join(root, packageDir) + '/'));
    inspect(entry);
  }
  return sha(JSON.stringify(parts));
}
// Admission to create an empty directory only. Never reuse a pre-creation
// fingerprint in the launcher: preview and begin must each verify independently.
export function checkNewBagInstall(root: string): void {
  installed(root);
}
function syncDir(path: string) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function create(path: string, contents: string) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeFileSync(fd, contents); fsyncSync(fd); } finally { closeSync(fd); }
  syncDir(dirname(path));
}
// A readonly SQLite connection can still create -wal/-shm. After a confirmed
// shutdown and with no sidecars, inspect only a bounded, private memory copy.
function inspectImage<T>(bytes: Buffer, inspect: (db: Database.Database) => T): T {
  check(bytes.length >= 100 && bytes.subarray(0, 16).toString() === 'SQLite format 3\0' && bytes[18] === 2 && bytes[19] === 2);
  const image = Buffer.from(bytes);
  image[18] = image[19] = 1; // deserialized databases cannot run WAL
  const db = new Database(image, { readonly: true });
  try {
    check(db.pragma('quick_check', { simple: true }) === 'ok');
    return inspect(db);
  } finally { db.close(); }
}
function checkStopped(bytes: Buffer, saved: Selection) {
  inspectImage(bytes, db => {
    check(db.prepare('SELECT version FROM schema_migrations ORDER BY version').pluck().all().join(',') === '1,2,3,4,5,6,7,8,9');
    check(db.prepare('SELECT status FROM runtime_control_interlock WHERE id=1').pluck().get() === 'clean');
    const rows = db.prepare<[], { key: unknown; value: unknown }>(
      "SELECT key,value FROM memory_scope WHERE CAST(key AS TEXT) GLOB 'player-commission:*' LIMIT 2").all();
    if (commissioned(saved.mode)) {
      check(rows.length === 1 && rows[0]);
      assertCommissionMarker(rows[0].key, rows[0].value, { serverProfileId: 'minecraft-26.1-candidate',
        accountId: saved.username, worldGenerationId: saved.world, dimensionId: 'minecraft:overworld' },
      saved.mode === 'fixed' ? 'fixed' : undefined);
    } else check(!rows.length);
  });
}

function profileBytes(root: string, port: number, s: Selection) {
  return JSON.stringify({ profile: 'minecraft-26.1-candidate', targetHost: '127.0.0.1', targetPort: port,
    allowMinecraftUpstream: true, allowModelNetwork: s.mode === 'questions' || s.mode === 'commission', candidate: {
      root, username: s.username, world: s.world, maxDigs: commissioned(s.mode) ? 1 : 0,
      ...(commissioned(s.mode) && { materials: ['dirt', 'grass_block'], allowApproach: s.approach }) } });
}

const generation = (s: BigIntStats) => [s.dev, s.ino, s.mode, s.uid, s.nlink, s.size, s.ctimeNs, s.mtimeNs].join(':');
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

// Hold the private directory open throughout: a rename must not redirect a later
// read to a different directory, even if the original name is restored afterwards.
// These are snapshot checks, not a lease: transient activity that leaves all bytes,
// identities and filesystem timestamps unchanged between checks cannot be excluded.
export function stoppedPlayerCommission(root: string, state: string, port: number):
  'unclaimed' | 'unknown' | 'observed' | 'declined' | 'no-target' {
  const descriptors: number[] = [];
  try {
    check(arguments.length === 3 && process.platform === 'linux' && process.versions.node.startsWith('22.'));
    check(Number.isInteger(port) && port >= 1024 && port <= 65535);
    check(root === resolve(root) && root !== '/' && !root.includes('\0') && root !== state &&
      !root.startsWith(state + '/') && !state.startsWith(root + '/'));
    directories(state, true);
    const initial = lstatSync(state, { bigint: true });
    check(initial.isDirectory() && Number(initial.uid) === uid && (initial.mode & 0o7777n) === 0o700n);
    const dir = openSync(state, readFlags | constants.O_DIRECTORY);
    descriptors.push(dir);
    const anchor = `/proc/self/fd/${dir}`;
    function verifyDirectory() {
      directories(state, true);
      check(generation(fstatSync(dir, { bigint: true })) === generation(initial));
      check(readdirSync(anchor).sort().join('/') === 'player.sqlite/profile.json/stopped.json');
      check(generation(lstatSync(state, { bigint: true })) === generation(initial));
    }
    verifyDirectory();
    function pin(name: string, limit: number) {
      const path = join(anchor, name), info = lstatSync(path, { bigint: true });
      check(info.isFile() && info.nlink === 1n && Number(info.uid) === uid && (info.mode & 0o7777n) === 0o600n &&
        info.size > 0n && info.size <= BigInt(limit));
      const fd = openSync(path, readFlags);
      descriptors.push(fd);
      function verify() {
        check(generation(fstatSync(fd, { bigint: true })) === generation(info));
        check(generation(lstatSync(path, { bigint: true })) === generation(info));
      }
      verify();
      function read(expected?: Buffer) {
        verify();
        const size = Number(info.size), data = Buffer.alloc(expected ? Math.min(size, 65536) : size);
        for (let offset = 0; offset < size;) {
          const n = readSync(fd, data, expected ? 0 : offset, Math.min(data.length, size - offset), offset);
          check(n > 0);
          if (expected) check(data.subarray(0, n).equals(expected.subarray(offset, offset + n)));
          offset += n;
        }
        verify();
        return expected ?? data;
      }
      return { info, read };
    }
    const receipt = pin('stopped.json', 4096), config = pin('profile.json', 16384), store = pin('player.sqlite', 64 * 1024 * 1024);
    verifyDirectory();
    const raw = receipt.read();
    const row = cleanRecord.parse(JSON.parse(raw.toString('utf8')));
    const saved = row.saved;
    check(raw.equals(Buffer.from(JSON.stringify(row))) && commissioned(saved.mode) && saved.port === port);
    const profile = config.read();
    check(profile.equals(Buffer.from(profileBytes(root, port, saved))));
    const data = store.read();
    check(row.database === sha(`${store.info.dev}:${store.info.ino}:${sha(data)}`));
    const result = inspectImage(data, db => stoppedCommissionState(db, {
      serverProfileId: 'minecraft-26.1-candidate', accountId: saved.username,
      worldGenerationId: saved.world, dimensionId: 'minecraft:overworld',
    }, saved.mode === 'fixed' ? 'fixed' : undefined));
    store.read(data); config.read(profile); receipt.read(raw); verifyDirectory();
    return result;
  } catch { throw Error('player-setup-unavailable'); }
  finally { for (const fd of descriptors.reverse()) closeSync(fd); }
}

export function openPlayerFiles(options: Options, inventoryOnly?: true) {
  check(inventoryOnly === undefined || inventoryOnly === true);
  if (inventoryOnly) check(!('apiKeyFile' in options));
  const { root, state, port, apiKeyFile } = options;
  const hasReference = 'apiKeyFile' in options;
  check(process.platform === 'linux' && process.versions.node.startsWith('22.') && Number.isInteger(port) && port >= 1024 && port <= 65535);
  const db = join(state, 'player.sqlite'), config = join(state, 'profile.json'), pair = join(state, 'pair.code');
  const dirty = join(state, 'active'), receipt = join(state, 'stopped.json');
  function privateRoot() {
    directories(state, true);
    const s = lstatSync(state, { bigint: true });
    check(Number(s.uid) === uid && (s.mode & 0o7777n) === 0o700n && state !== root && !root.startsWith(state + '/') && !state.startsWith(root + '/'));
    return `${s.dev}:${s.ino}`;
  }
  const directory = privateRoot();
  function modelReference() {
    if (apiKeyFile === undefined) return '';
    check(resolve(apiKeyFile) === apiKeyFile && !apiKeyFile.startsWith(state + '/') && !apiKeyFile.startsWith(root + '/'));
    directories(dirname(apiKeyFile), true);
    check(fileInfo(apiKeyFile, 8192, 'key').size > 0);
    return stamp(apiKeyFile);
  }
  // Check reference separation before *any* reads of the install or stored profile.
  modelReference();
  function paths() {
    check(privateRoot() === directory);
    return readdirSync(state).sort().join('/');
  }
  function choices(input: Selection) {
    const value = selection.parse(input);
    if (inventoryOnly) check(value.mode === 'inventory' && !value.approach && !('landmark' in input) && !('apiKeyFile' in input));
    check(value.port === port && (!value.approach || commissioned(value.mode)));
    if (value.mode === 'fixed') check(!hasReference);
    else if (value.mode !== 'inventory') check(apiKeyFile);
    return value;
  }
  function profile(s: Selection) {
    return profileBytes(root, port, s);
  }
  function database(stopped?: Selection) {
    const info = fileInfo(db, 64 * 1024 * 1024);
    const bytes = readFileSync(db);
    if (stopped) checkStopped(bytes, stopped);
    return sha(`${info.dev}:${info.ino}:${sha(bytes)}`);
  }
  function prior() {
    const names = paths();
    if (!names) return undefined;
    check(names === 'player.sqlite/profile.json/stopped.json');
    fileInfo(receipt, 4096); fileInfo(config, 16384);
    const raw = readFileSync(receipt, 'utf8');
    const row = cleanRecord.parse(JSON.parse(raw));
    check(JSON.stringify(row) === raw && profile(choices(row.saved)) === readFileSync(config, 'utf8') && row.database === database(row.saved));
    return row;
  }
  let previous = prior(), preview: string | undefined, closed = false;
  let active: { selection: Selection; run: string; code: string; inode?: number } | undefined;
  function fingerprint(s: Selection) {
    const key = modelReference();
    check(!closed && !active && JSON.stringify(previous) === JSON.stringify(prior()));
    check(!previous || JSON.stringify(s) === JSON.stringify(previous.saved));
    const files = previous ? [db, config, receipt].map(stamp) : [];
    return sha(JSON.stringify([installed(root), s, directory, stamp(state), previous, files, key]));
  }
  function end(clean: boolean) {
    const current = active;
    check(current);
    active = undefined; closed = true;
    check(privateRoot() === directory);
    fileInfo(pair, 40);
    check(readFileSync(pair, 'utf8') === current.code);
    unlinkSync(pair); syncDir(state);
    if (clean !== true) return;
    check(paths() === 'active/player.sqlite/profile.json');
    fileInfo(dirty, 32); fileInfo(config, 16384);
    check(readFileSync(dirty, 'utf8') === current.run && readFileSync(config, 'utf8') === profile(current.selection));
    check(current.inode === undefined || current.inode === lstatSync(db).ino);
    const row = { v: 1 as const, saved: current.selection, run: current.run, database: database(current.selection) };
    // A new active -> clean cycle must have checkpointed fresh DB bytes.
    check(row.database !== previous?.database);
    create(receipt, JSON.stringify(row));
    unlinkSync(dirty); syncDir(state);
    previous = row; closed = false;
  }
  return {
    get saved() { return previous && { ...previous.saved }; },
    verify(input: Selection): string {
      preview = undefined;
      preview = fingerprint(choices(input));
      return preview;
    },
    begin(input: Selection) {
      const expected = preview;
      preview = undefined;
      const s = choices(input);
      check(expected && fingerprint(s) === expected);
      const run = randomBytes(16).toString('hex'), code = randomBytes(20).toString('hex');
      const init = !previous && commissioned(s.mode);
      // The IPC authority is derived from the approved selection, never reloaded from state.
      const expectedProfile = profile(s);
      closed = true;
      // The exclusive, fsynced dirty file doubles as the lock. Never reclaim
      // it on timeout or process death. Only this owner may retire the pairing.
      create(dirty, run);
      if (previous) {
        check(paths() === 'active/player.sqlite/profile.json/stopped.json');
        check(readFileSync(receipt, 'utf8') === JSON.stringify(previous) && previous.database === database());
        unlinkSync(receipt); syncDir(state);
      } else {
        check(paths() === 'active');
        create(config, expectedProfile);
        if (!init) create(db, '');
      }
      const inode = init ? undefined : lstatSync(db).ino;
      create(pair, code);
      active = { selection: s, run, code, inode }; closed = false;
      return { db, config, pair, code, init,
        ...((s.mode === 'fixed' || inventoryOnly) && { binding: { profile: expectedProfile, run, code } }) };
    },
    end,
    close() { if (active) end(false); closed = true; preview = undefined; },
  };
}
