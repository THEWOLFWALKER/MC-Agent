import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { canonicalJson, canonicalScopeKey, resolveStableScope, StableScopeSchema, type StableScope } from '../contracts/context.js';
import type { BodyContext } from '../contracts/index.js';
import { RuntimeOwnershipLock } from '../execution/ownership.js';
import { SQLiteStore } from './store.js';

const key = 'player-commission:v1';
const integer = z.number().int().safe();
const cell = z.object({ x: integer, y: integer, z: integer }).strict();
const planSchema = z.object({ block: z.enum(['dirt', 'grass_block']), target: cell, from: cell, stand: cell,
  dirtBefore: integer.nonnegative().lt(Number.MAX_SAFE_INTEGER) }).strict();
export type CommissionPlan = z.infer<typeof planSchema>;
type Terminal = 'declined' | 'no-target' | 'unknown' | 'observed';
export type CommissionRow = {
  state: 'ready' | 'model' | 'prepared' | 'spent' | Terminal;
  requestId?: string;
  plan?: CommissionPlan;
};
const base = { version: z.literal(1), scopeKey: z.string().regex(/^[a-f0-9]{64}$/) };
const claimed = { ...base, requestId: z.string().uuid(), acquisition: z.string().uuid(),
  owner: z.string().regex(/^owner_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[1-9]\d*$/) };
const record = z.union([
  z.object({ ...base, state: z.literal('ready') }).strict(),
  z.object({ ...claimed, state: z.enum(['model', 'declined', 'no-target', 'unknown']) }).strict(),
  z.object({ ...claimed, state: z.enum(['prepared', 'spent', 'observed', 'unknown']), plan: planSchema }).strict(),
]);
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('commission-unavailable');
}
function identity(context: BodyContext | StableScope): string {
  const resolved = resolveStableScope(context);
  requireValid(resolved.status === 'resolved');
  return canonicalScopeKey(StableScopeSchema.parse(resolved.scope));
}

// A dedicated DB is always born on v9. Compare its full DDL (including indexes,
// constraints and absence of triggers) against a pristine store, never migrate it here.
const schema = (store: SQLiteStore) => JSON.stringify(store.db.prepare(
  `SELECT type,name,sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name`).all());
let pristine: string | undefined;
function verifySchema(store: SQLiteStore) {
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
function load(store: SQLiteStore, scopeKey: string) {
  const rows = store.db.prepare(markers).all() as Array<{ key: unknown; value: unknown }>;
  const row = rows[0];
  requireValid(rows.length === 1 && row?.key === key && typeof row.value === 'string');
  const parsed = record.safeParse(JSON.parse(row.value));
  requireValid(parsed.success && parsed.data.scopeKey === scopeKey && canonicalJson(parsed.data) === row.value);
  return { raw: row.value, data: parsed.data };
}
export function assertOrdinaryDatabase(path: string): void {
  const store = new SQLiteStore(path, { readonly: true });
  try { requireValid(!hasCommissionMarker(store)); } finally { store.close(); }
}
export function assertCommissionDatabase(path: string, scope: StableScope): void {
  const store = new SQLiteStore(path, { readonly: true });
  try {
    verifySchema(store);
    requireValid(!store.db.prepare('SELECT 1 FROM main.goals LIMIT 1').get());
    const interlock = store.getRuntimeInterlock();
    requireValid(!interlock || interlock.status === 'clean');
    load(store, identity(StableScopeSchema.strict().parse(scope)));
  } finally { store.close(); }
}

// A lock instance keeps its epoch even after release/acquire. Its record object,
// however, is unique per acquisition, including two acquired in the same millisecond.
const acquisitions = new WeakMap<object, string>();
export function commissionLedger(store: SQLiteStore, ownership: RuntimeOwnershipLock, context: BodyContext | StableScope) {
  const scopeKey = identity(context);
  const { db } = store;
  const lock = ownership?.owner;
  requireValid(lock);
  const acquisition = acquisitions.get(lock) ?? randomUUID();
  acquisitions.set(lock, acquisition);
  function guard() {
    requireValid(ownership instanceof RuntimeOwnershipLock && lock && ownership.owner === lock && ownership.held &&
      acquisitions.get(lock) === acquisition && ownership.epoch === lock.epoch &&
      db.open && !db.memory && !db.readonly && db.name === ownership.databasePath &&
      readFileSync(ownership.lockPath, 'utf8') === JSON.stringify(lock));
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
      const { raw, data } = load(store, scopeKey);
      if (data.state === 'ready') requireValid(state === 'model');
      else {
        requireValid(data.owner === ownership.epoch && data.acquisition === acquisition && requestId === data.requestId);
        requireValid((data.state === 'model' && ['prepared', 'declined', 'no-target', 'unknown'].includes(state)) ||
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
          .run(key, canonicalJson({ version: 1, scopeKey, state: 'ready' }));
      });
    },
    read(): CommissionRow {
      guard();
      verifySchema(store);
      const { data } = load(store, scopeKey);
      if (data.state === 'ready') return { state: 'ready' };
      return { state: data.state, requestId: data.requestId, ...('plan' in data && { plan: data.plan }) };
    },
    claimModel(requestId: string) { advance(requestId, 'model'); },
    prepare(requestId: string, plan: CommissionPlan) { advance(requestId, 'prepared', plan); },
    claimAction(requestId: string) { advance(requestId, 'spent'); },
    finish(requestId: string, state: Terminal) {
      requireValid(['declined', 'no-target', 'unknown', 'observed'].includes(state));
      advance(requestId, state);
    },
  };
}
