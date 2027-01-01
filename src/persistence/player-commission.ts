import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { canonicalJson, canonicalScopeKey, resolveStableScope, StableScopeSchema, type StableScope } from '../contracts/context.js';
import type { BodyContext } from '../contracts/index.js';
import { RuntimeOwnershipLock } from '../execution/ownership.js';
import { SQLiteStore } from './store.js';

const fixedKey = 'player-commission:fixed:v1';
const modelKey = 'player-commission:v1';
const integer = z.number().int().safe();
const cell = z.object({ x: integer, y: integer, z: integer }).strict();
const planSchema = z.object({ block: z.enum(['dirt', 'grass_block']), target: cell, from: cell, stand: cell,
  dirtBefore: integer.nonnegative().lt(Number.MAX_SAFE_INTEGER) }).strict();
export type CommissionPlan = z.infer<typeof planSchema>;
type Terminal = 'declined' | 'no-target' | 'unknown' | 'observed';
export type CommissionRow = {
  state: 'ready' | 'model' | 'fixed' | 'prepared' | 'spent' | Terminal;
  requestId?: string;
  plan?: CommissionPlan;
};
const base = { version: z.literal(1), scopeKey: z.string().regex(/^[a-f0-9]{64}$/) };
const claimed = { ...base, requestId: z.string().uuid(), acquisition: z.string().uuid(),
  owner: z.string().regex(/^owner_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[1-9]\d*$/) };
const modelRecord = z.union([
  z.object({ ...base, state: z.literal('ready') }).strict(),
  z.object({ ...claimed, state: z.enum(['model', 'declined', 'no-target', 'unknown']) }).strict(),
  z.object({ ...claimed, state: z.enum(['prepared', 'spent', 'observed', 'unknown']), plan: planSchema }).strict(),
]);
// Even common states (including ready and observed) are not interchangeable.
// The dedicated key, strict record marker and domain-separated scope must agree.
const fixed = z.literal(true);
const fixedRecord = z.union([
  z.object({ ...base, fixed, state: z.literal('ready') }).strict(),
  z.object({ ...claimed, fixed, state: z.enum(['fixed', 'no-target', 'unknown']) }).strict(),
  z.object({ ...claimed, fixed, state: z.enum(['prepared', 'spent', 'observed', 'unknown']), plan: planSchema }).strict(),
]);
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('commission-unavailable');
}
function identity(context: BodyContext | StableScope, mode?: 'fixed') {
  requireValid(mode === undefined || mode === 'fixed');
  const resolved = resolveStableScope(context);
  requireValid(resolved.status === 'resolved');
  const stable = canonicalScopeKey(StableScopeSchema.parse(resolved.scope));
  return mode === 'fixed'
    ? { key: fixedKey, scopeKey: createHash('sha256').update(JSON.stringify([fixedKey, stable])).digest('hex'), record: fixedRecord }
    : { key: modelKey, scopeKey: stable, record: modelRecord };
}

// A dedicated DB is always born on v9. Compare its full DDL (including indexes,
// constraints and absence of triggers) against a pristine store, never migrate it here.
const schema = (store: Pick<SQLiteStore, 'db'>) => JSON.stringify(store.db.prepare(
  `SELECT type,name,sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name`).all());
let pristine: string | undefined;
function verifySchema(store: Pick<SQLiteStore, 'db'>) {
  if (!pristine) {
    const reference = new SQLiteStore();
    try { pristine = schema(reference); } finally { reference.close(); }
  }
  requireValid(schema(store) === pristine && !store.db.prepare('SELECT 1 FROM temp.sqlite_schema LIMIT 1').get());
  requireValid(store.db.prepare('SELECT version FROM main.schema_migrations ORDER BY version').pluck().all().join(',') === '1,2,3,4,5,6,7,8,9');
}

const markers = `SELECT key,value FROM main.memory_scope WHERE CAST(key AS TEXT) GLOB 'player-commission:*' LIMIT 2`;
export function hasCommissionMarker(store: SQLiteStore): boolean {
  if (!store.db.prepare("SELECT 1 FROM main.sqlite_schema WHERE name='memory_scope' COLLATE NOCASE").get()) return false;
  return Boolean(store.db.prepare(markers).get());
}
function parseMarker(key: unknown, value: unknown, binding: ReturnType<typeof identity>) {
  requireValid(key === binding.key && typeof value === 'string');
  const parsed = binding.record.safeParse(JSON.parse(value));
  requireValid(parsed.success && parsed.data.scopeKey === binding.scopeKey && canonicalJson(parsed.data) === value);
  return { raw: value, data: parsed.data };
}
// For the launcher's in-memory stopped snapshot. The caller must first check
// that the entire player-commission:* namespace contains exactly one row.
export function assertCommissionMarker(key: unknown, value: unknown, scope: StableScope, mode?: 'fixed'): void {
  parseMarker(key, value, identity(StableScopeSchema.strict().parse(scope), mode));
}
function load(store: Pick<SQLiteStore, 'db'>, binding: ReturnType<typeof identity>) {
  const rows = store.db.prepare(markers).all() as Array<{ key: unknown; value: unknown }>;
  requireValid(rows.length === 1);
  return parseMarker(rows[0].key, rows[0].value, binding);
}

/** Classify only the caller's detached snapshot. No paths, migration, ownership or resume capability. */
export function stoppedCommissionState(db: Database.Database, scope: StableScope, mode?: 'fixed'): 'unclaimed' | Terminal {
  try {
    requireValid(db instanceof Database && db.open && db.memory && db.readonly && db.name === ':memory:' && !db.inTransaction);
    const binding = identity(StableScopeSchema.strict().parse(scope), mode);
    const attached = db.pragma('database_list') as Array<{ name: string; file: string }>;
    // SQLite can register its empty temp schema when first queried (including by verifySchema).
    requireValid(attached.some(r => r.name === 'main') && attached.every(r => !r.file && (r.name === 'main' || r.name === 'temp')));
    verifySchema({ db });
    requireValid(db.pragma('main.integrity_check(1)', { simple: true }) === 'ok');
    requireValid(!db.prepare('PRAGMA main.foreign_key_check').get());
    requireValid(!db.prepare('SELECT 1 FROM main.goals LIMIT 1').get());
    const locks = db.prepare(`SELECT updated_at FROM main.runtime_control_interlock
      WHERE id=1 AND status='clean' AND child_identity_json IS NULL AND helper_identity_json IS NULL AND reason IS NULL`).pluck().all();
    requireValid(locks.length === 1 && typeof locks[0] === 'string' && new Date(locks[0]).toISOString() === locks[0]);
    const { data } = load({ db }, binding);
    switch (data.state) {
      case 'ready': return 'unclaimed';
      case 'declined': case 'observed': case 'no-target': return data.state;
      default: return 'unknown';
    }
  } catch { throw new Error('commission-unavailable'); }
}

export function assertOrdinaryDatabase(path: string): void {
  const store = new SQLiteStore(path, { readonly: true });
  try { requireValid(!hasCommissionMarker(store)); } finally { store.close(); }
}
export function assertCommissionDatabase(path: string, scope: StableScope, mode?: 'fixed'): void {
  const binding = identity(StableScopeSchema.strict().parse(scope), mode);
  const store = new SQLiteStore(path, { readonly: true });
  try {
    verifySchema(store);
    requireValid(!store.db.prepare('SELECT 1 FROM main.goals LIMIT 1').get());
    const interlock = store.getRuntimeInterlock();
    requireValid(!interlock || interlock.status === 'clean');
    load(store, binding);
  } finally { store.close(); }
}

// A lock instance keeps its epoch even after release/acquire. Its record object,
// however, is unique per acquisition, including two acquired in the same millisecond.
const acquisitions = new WeakMap<object, string>();
export function commissionLedger(store: SQLiteStore, ownership: RuntimeOwnershipLock, context: BodyContext | StableScope, mode?: 'fixed') {
  const binding = identity(context, mode);
  const { key, scopeKey, record } = binding;
  const { db } = store;
  const lock = ownership?.owner;
  requireValid(lock);
  const original = mode === 'fixed' ? lstatSync(ownership.databasePath, { bigint: true }) : undefined;
  const acquisition = acquisitions.get(lock) ?? randomUUID();
  acquisitions.set(lock, acquisition);
  function guard() {
    requireValid(ownership instanceof RuntimeOwnershipLock && lock && ownership.owner === lock && ownership.held &&
      acquisitions.get(lock) === acquisition && ownership.epoch === lock.epoch &&
      db.open && !db.memory && !db.readonly && db.name === ownership.databasePath &&
      readFileSync(ownership.lockPath, 'utf8') === JSON.stringify(lock));
    if (original) {
      const file = lstatSync(ownership.databasePath, { bigint: true });
      requireValid(store.db === db && file.isFile() && file.nlink === 1n && file.dev === original.dev && file.ino === original.ino);
    }
  }
  function write(change: () => void) {
    guard();
    requireValid(!db.inTransaction && db.pragma('journal_mode', { simple: true }) === 'wal');
    // WAL defaults can be NORMAL: a spend must survive a power loss before the external call.
    db.pragma('synchronous = FULL');
    db.transaction(() => {
      verifySchema(store);
      change();
      guard();
    }).immediate();
  }
  function advance(requestId: string, state: Exclude<CommissionRow['state'], 'ready'>, plan?: CommissionPlan) {
    write(() => {
      const { raw, data } = load(store, binding);
      if (data.state === 'ready') requireValid(state === (mode ?? 'model'));
      else {
        requireValid(data.owner === ownership.epoch && data.acquisition === acquisition && requestId === data.requestId);
        requireValid((data.state === 'model' && ['prepared', 'declined', 'no-target', 'unknown'].includes(state)) ||
          (data.state === 'fixed' && ['prepared', 'no-target', 'unknown'].includes(state)) ||
          (data.state === 'prepared' && (state === 'spent' || state === 'unknown')) ||
          (data.state === 'spent' && (state === 'observed' || state === 'unknown')));
      }
      const next = record.parse({ ...data, state, requestId, owner: ownership.epoch, acquisition, ...(plan && { plan }) });
      const changed = db.prepare('UPDATE main.memory_scope SET value=? WHERE key=? AND value=?')
        .run(canonicalJson(next), key, raw).changes;
      requireValid(changed === 1);
    });
  }
  return {
    owns(): boolean {
      try { guard(); return true; } catch { return false; }
    },
    // Only called by explicit CLI initialization of an exclusively reserved new file.
    initialize(): void {
      write(() => {
        requireValid(!hasCommissionMarker(store) && !db.prepare('SELECT 1 FROM main.goals LIMIT 1').get());
        db.prepare('INSERT INTO main.memory_scope(key,value) VALUES (?,?)')
          .run(key, canonicalJson({ version: 1, scopeKey, state: 'ready', ...(mode === 'fixed' && { fixed: true }) }));
      });
    },
    read(): CommissionRow {
      guard();
      verifySchema(store);
      const { data } = load(store, binding);
      if (data.state === 'ready') return { state: 'ready' };
      return { state: data.state, requestId: data.requestId, ...('plan' in data && { plan: data.plan }) };
    },
    claimModel(requestId: string) { advance(requestId, 'model'); },
    claimFixed(requestId: string) { advance(requestId, 'fixed'); },
    prepare(requestId: string, plan: CommissionPlan) { advance(requestId, 'prepared', plan); },
    claimAction(requestId: string) { advance(requestId, 'spent'); },
    finish(requestId: string, state: Terminal) {
      requireValid(['declined', 'no-target', 'unknown', 'observed'].includes(state));
      advance(requestId, state);
    },
  };
}
