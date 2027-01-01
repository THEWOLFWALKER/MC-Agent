import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { openPlayerFiles } from './player-files.js';

export type PlayerReadinessReason = 'linux-required' | 'node22-required' | 'invalid-options'
  | 'private-state-required' | 'model-reference-required' | 'model-reference-invalid'
  | 'stop-unconfirmed' | 'state-rejected' | 'install-unverified' | 'local-checks-passed' | 'unknown';
export type PlayerReadiness = Readonly<{
  scope: 'offline-only'; launchAuthorized: false; reason: PlayerReadinessReason;
}>;
const report = (reason: PlayerReadinessReason): PlayerReadiness => ({ scope: 'offline-only', launchAuthorized: false, reason });
const absolute = z.string().min(2).refine(p => !p.includes('\0') && p.startsWith('/') && resolve(p) === p);
const options = z.object({ root: absolute, state: absolute, apiKeyFile: absolute.optional(), port: z.number().int().min(1024).max(65535) }).strict();
type Options = Parameters<typeof openPlayerFiles>[0];

// Only duplicate metadata checks needed to distinguish the launcher's single
// opaque refusal. None of these diagnostics can grant a successful preflight.
function privateTree(dir: string, state: boolean) {
  const uid = process.getuid!();
  if (realpathSync.native(dir) !== dir || dir === '/') return false;
  for (let at = dir; ; at = dirname(at)) {
    const s = lstatSync(at);
    const sticky = at !== dir && s.uid === 0 && (s.mode & 0o1000);
    if (!s.isDirectory() || (s.uid !== uid && s.uid !== 0) || ((s.mode & 0o022) && !sticky)
      || lstatSync(join(at, '.git'), { throwIfNoEntry: false })) return false;
    if (at === dir && state && (s.uid !== uid || (s.mode & 0o7777) !== 0o700)) return false;
    if (at === '/') return true;
  }
}
function privateFile(path: string, limit: number, allowReadOnly = false) {
  const s = lstatSync(path), mode = s.mode & 0o7777;
  return s.isFile() && s.uid === process.getuid!() && s.nlink === 1 && s.size > 0 && s.size <= limit
    && (mode === 0o600 || allowReadOnly && mode === 0o400) && realpathSync.native(path) === path;
}

// The launcher rejects a model-backed saved selection before checking its DB
// when no model file was supplied. This bounded hint reports a missing prerequisite,
// not that the database, selection, prior stop, or a replacement key is valid.
function needsModel({ state, port }: Options) {
  const path = join(state, 'stopped.json');
  if (!privateFile(path, 4096)) return false;
  const record = z.object({ v: z.literal(1),
    saved: z.object({ version: z.literal('26.1'), auth: z.literal('offline'), port: z.literal(port),
      username: z.string().regex(/^[a-zA-Z0-9_]{3,16}$/), world: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
      mode: z.enum(['questions', 'commission']), approach: z.boolean() }).strict(),
    run: z.string().regex(/^[a-f0-9]{32}$/), database: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
  const raw = readFileSync(path, 'utf8');
  const result = record.safeParse(JSON.parse(raw));
  return result.success && JSON.stringify(result.data) === raw && (!result.data.saved.approach || result.data.saved.mode === 'commission');
}

/** Advisory only: check fixed local files, never call begin, issue a ticket,
 * validate key contents, inspect the web/worker build, or attempt a connection. */
export function playerReadiness(input: unknown): PlayerReadiness {
  try {
    if (process.platform !== 'linux' || !process.getuid) return report('linux-required');
    if (!process.versions.node.startsWith('22.')) return report('node22-required');
    if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) return report('invalid-options');
    const fields = Object.getOwnPropertyDescriptors(input);
    if (Reflect.ownKeys(fields).some(key => typeof key !== 'string' || !fields[key].enumerable || !('value' in fields[key]))) return report('invalid-options');
    const parsed = options.safeParse(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value])));
    if (!parsed.success) return report('invalid-options');
    const { root, state, apiKeyFile, port } = parsed.data;
    let names: string[];
    try {
      if (root === state || root.startsWith(state + '/') || state.startsWith(root + '/') || !privateTree(state, true)) return report('private-state-required');
      names = readdirSync(state);
    } catch { return report('private-state-required'); }
    if (names.includes('active')) return report('stop-unconfirmed');
    if (names.length && names.sort().join('/') !== 'player.sqlite/profile.json/stopped.json') return report('state-rejected');
    if (apiKeyFile !== undefined) {
      try {
        if (apiKeyFile.startsWith(root + '/') || apiKeyFile.startsWith(state + '/') || !privateTree(dirname(apiKeyFile), false)
          || !privateFile(apiKeyFile, 8192, true)) return report('model-reference-invalid');
      } catch { return report('model-reference-invalid'); }
    }
    // A competing owner may change the state while installation files are
    // being checked. In that case never report the install as the cause.
    const stateStamp = () => [state, ...names.map(name => join(state, name)), ...(apiKeyFile ? [apiKeyFile] : [])].map(path => {
      const s = lstatSync(path, { bigint: true });
      return `${s.dev}:${s.ino}:${s.ctimeNs}`;
    }).join('/');
    const initial = stateStamp();
    const changed = () => {
      if (!privateTree(state, true)) return report('private-state-required');
      if (lstatSync(join(state, 'active'), { throwIfNoEntry: false })) return report('stop-unconfirmed');
      return stateStamp() !== initial ? report('unknown') : undefined;
    };
    let files: ReturnType<typeof openPlayerFiles>;
    try { files = openPlayerFiles(parsed.data); }
    catch {
      const concurrent = changed();
      if (concurrent) return concurrent;
      try { if (names.length && !apiKeyFile && needsModel(parsed.data)) return report('model-reference-required'); }
      catch { /* Unreadable or malformed receipts are not evidence of model use. */ }
      return report('state-rejected');
    }
    try {
      // For a fresh directory this local-only selection exercises the same
      // candidate lock/manifest/entrypoint checks as the launcher's preview.
      const selection = files.saved ?? { version: '26.1', auth: 'offline', port, username: 'OfflineCheck',
        world: 'offline-check', mode: 'inventory', approach: false };
      const stamp = files.verify(selection);
      return changed() ?? report(typeof stamp === 'string' && /^[a-f0-9]{64}$/.test(stamp) ? 'local-checks-passed' : 'unknown');
    } catch { return changed() ?? report('install-unverified'); }
    finally { files.close(); }
  } catch { return report('unknown'); }
}
