import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { canonicalJson, canonicalScopeKey } from '../../src/contracts/context.js';
import { stoppedCommissionState } from '../../src/persistence/player-commission.js';
import { SQLiteStore } from '../../src/persistence/store.js';

const scope = { serverProfileId: 'minecraft-26.1-candidate', accountId: 'Synthetic', worldGenerationId: 'fixture', dimensionId: 'minecraft:overworld' };
const fixedKey = 'player-commission:fixed:v1', modelKey = 'player-commission:v1';
const stable = canonicalScopeKey(scope);
const claim = { owner: `owner_${randomUUID()}:1`, requestId: randomUUID(), acquisition: randomUUID() };
const point = { x: 0, y: 3, z: 0 };
const plan = { block: 'dirt', target: { ...point, x: 1 }, from: point, stand: point, dirtBefore: 0 };
const opened: Database.Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) if (db.open) db.close(); });
function fixture(state = 'ready', mode?: 'fixed') {
  const source = new SQLiteStore();
  opened.push(source.db);
  source.setRuntimeInterlock('clean');
  const key = mode ? fixedKey : modelKey;
  const scopeKey = mode ? createHash('sha256').update(JSON.stringify([fixedKey, stable])).digest('hex') : stable;
  const value = canonicalJson({ version: 1, scopeKey, state, ...(mode && { fixed: true }), ...(state !== 'ready' && claim),
    ...(['prepared','spent','observed'].includes(state) && { plan }) });
  source.db.prepare('INSERT INTO memory_scope(key,value) VALUES(?,?)').run(key, value);
  const copy = (readonly = true) => {
    const db = new Database(source.db.serialize(), { readonly });
    opened.push(db); return db;
  };
  return { source, db: source.db, copy, key, value };
}
for (const mode of [undefined, 'fixed'] as const) {
  it.each(['ready', mode ?? 'model', 'prepared', 'spent', 'unknown', 'no-target', 'observed', ...(mode ? [] : ['declined'])])(
    `${mode ?? 'model'}: returns only a stopped category for %s without changing the image`, state => {
      const db = fixture(state, mode).copy();
      const bytes = db.serialize();
      const expected = state === 'ready' ? 'unclaimed' : ['model','fixed','prepared','spent'].includes(state) ? 'unknown' : state;
      expect(stoppedCommissionState(db, scope, mode)).toBe(expected);
      expect(stoppedCommissionState(db, scope, mode)).toBe(expected);
      expect(db.open && db.serialize().equals(bytes)).toBe(true);
      expect(() => stoppedCommissionState(db, scope, mode ? undefined : 'fixed')).toThrow();
      for (const field of Object.keys(scope)) expect(() => stoppedCommissionState(db, { ...scope, [field]: 'other' }, mode)).toThrow();
    });
}
it('accepts only open readonly standalone memory snapshots, not query-only or attached databases', () => {
  const { db, copy } = fixture();
  const writable = copy(false); writable.pragma('query_only=ON');
  const attached = copy(); attached.exec("ATTACH DATABASE ':memory:' AS other");
  const temp = copy(); temp.exec('CREATE TEMP VIEW test AS SELECT 1');
  const txn = copy(); txn.exec('BEGIN');
  const closed = copy(); closed.close();
  for (const candidate of [db, writable, attached, temp, txn, closed, { ...copy() } as Database.Database]) {
    expect(() => stoppedCommissionState(candidate, scope)).toThrow('commission-unavailable');
  }
});
it.each([
  'DELETE FROM runtime_control_interlock', "UPDATE runtime_control_interlock SET status='active'",
  "UPDATE runtime_control_interlock SET status='closing'", "UPDATE runtime_control_interlock SET status='uncertain'",
  "UPDATE runtime_control_interlock SET helper_identity_json='{}'", "UPDATE runtime_control_interlock SET reason='error'",
  "UPDATE runtime_control_interlock SET updated_at='bad'", 'DELETE FROM schema_migrations WHERE version=8',
  "PRAGMA foreign_keys=OFF; INSERT INTO effects(effect_id,execution_id,context,status,intent_json) VALUES ('e','missing','{}','unknown','{}')",
  'CREATE INDEX extra ON memory_scope(value)', 'CREATE TRIGGER changed BEFORE INSERT ON memory_scope BEGIN SELECT 1; END',
  "INSERT INTO goals(goal_id,revision,status,body_context,spec_json,created_at,updated_at) VALUES ('g',1,'active','{}','{}','t','t')",
  'DELETE FROM memory_scope', "INSERT INTO memory_scope SELECT 'player-commission:fixed:v1',value FROM memory_scope",
  "INSERT INTO memory_scope SELECT CAST(key AS BLOB),value FROM memory_scope", 'UPDATE memory_scope SET value=CAST(value AS BLOB)',
  "UPDATE memory_scope SET value=value||' '", "UPDATE memory_scope SET value='not-json'", "UPDATE memory_scope SET value=value||char(0)||'bad'",
  "UPDATE memory_scope SET value=json_set(value,'$.extra',1)", "UPDATE memory_scope SET value=json_set(value,'$.state','observed')",
])('rejects contaminated stopped copies: %s', sql => {
  const { db, copy } = fixture(); db.exec(sql);
  expect(() => stoppedCommissionState(copy(), scope)).toThrow('commission-unavailable');
});
it('never accepts a fixed declined, a model in the fixed stage, an unrecognized mode, or extra scope fields', () => {
  expect(() => stoppedCommissionState(fixture('declined', 'fixed').copy(), scope, 'fixed')).toThrow();
  expect(() => stoppedCommissionState(fixture('fixed').copy(), scope)).toThrow();
  const db = fixture().copy();
  expect(() => stoppedCommissionState(db, scope, 'model' as 'fixed')).toThrow();
  const extra = { ...scope, dimension: 'overworld' };
  expect(() => stoppedCommissionState(db, extra)).toThrow();
});
