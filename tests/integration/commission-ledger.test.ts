import { afterEach, expect, it } from 'vitest';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeOwnershipLock } from '../../src/execution/ownership.js';
import { SQLiteStore } from '../../src/persistence/store.js';
import { assertCommissionDatabase, assertOrdinaryDatabase, commissionLedger, hasCommissionMarker } from '../../src/persistence/player-commission.js';

const scope = { serverProfileId: 'local', accountId: 'player', worldGenerationId: 'world', dimensionId: 'overworld' };
const body = { serverProfileId: 'local', accountId: 'player', worldGenerationId: 'world', dimension: 'overworld', connectionEpoch: 'a', bodyEpoch: 'b' };
const request = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const plan = { block: 'grass_block' as const, target: { x: 1, y: 60, z: -1 }, from: { x: 0, y: 60, z: 0 }, stand: { x: 1, y: 60, z: 0 }, dirtBefore: 4 };
const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });
function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'commission-ledger-'));
  const file = join(root, 'test.db');
  cleanup.push(() => {
    if (realpathSync(root) !== root || !root.startsWith(join(realpathSync(tmpdir()), 'commission-ledger-'))) throw Error('unsafe cleanup');
    rmSync(root, { recursive: true });
  });
  const open = () => {
    const owner = new RuntimeOwnershipLock(file);
    owner.acquire();
    const store = new SQLiteStore(file);
    const close = () => { if (store.db.open) store.close(); owner.release(); };
    cleanup.push(close);
    return { store, owner, close, ledger: commissionLedger(store, owner, body) };
  };
  return { file, open, ...open() };
}

it('commits each spend before returning and never reissues or mutates a terminal row', () => {
  const { file, ledger, store, owner } = fixture();
  const rival = commissionLedger(store, owner, scope);
  expect(hasCommissionMarker(store)).toBe(false);
  assertOrdinaryDatabase(file);
  expect(() => ledger.read()).toThrow();
  ledger.initialize();
  expect(ledger.read()).toEqual({ state: 'ready' });
  expect(() => rival.initialize()).toThrow();
  expect(() => ledger.claimModel('invalid')).toThrow();
  const reader = new SQLiteStore(file, { readonly: true });
  cleanup.push(() => reader.close());
  const visible = () => reader.db.prepare("SELECT json_extract(value,'$.state') FROM memory_scope WHERE key GLOB 'player-commission:*'").pluck().get();
  ledger.claimModel(request);
  expect(visible()).toBe('model');
  for (const id of [request, other]) expect(() => rival.claimModel(id)).toThrow();
  expect(() => ledger.finish(request, 'observed')).toThrow();
  expect(() => ledger.claimAction(request)).toThrow();
  expect(() => ledger.prepare(other, plan)).toThrow();
  expect(() => ledger.prepare(request, { ...plan, dirtBefore: -1 })).toThrow();
  expect(() => ledger.prepare(request, { ...plan, target: { ...plan.target, x: 0.5 } })).toThrow();
  ledger.prepare(request, plan);
  expect(() => rival.prepare(request, plan)).toThrow();
  expect(() => ledger.claimAction(other)).toThrow();
  expect(() => ledger.finish(request, 'observed')).toThrow();
  ledger.claimAction(request);
  expect(visible()).toBe('spent');
  expect(() => rival.claimAction(request)).toThrow();
  expect(() => ledger.finish(request, 'declined')).toThrow();
  ledger.finish(request, 'observed');
  expect(() => ledger.finish(request, 'unknown')).toThrow();
  expect(rival.read()).toEqual({ state: 'observed', requestId: request, plan });
  expect(() => assertOrdinaryDatabase(file)).toThrow();
  assertCommissionDatabase(file, scope);
});

it.each(['model', 'prepared', 'spent'] as const)('restart after %s never regains write authority', stage => {
  const { ledger, close, open } = fixture();
  ledger.initialize(); ledger.claimModel(request);
  if (stage !== 'model') ledger.prepare(request, plan);
  if (stage === 'spent') ledger.claimAction(request);
  close();
  const { store, owner } = open();
  const next = commissionLedger(store, owner, { ...body, connectionEpoch: 'new', bodyEpoch: 'new' });
  expect(next.read().state).toBe(stage);
  expect(() => next.initialize()).toThrow();
  expect(() => next.claimModel(other)).toThrow();
  expect(() => next.prepare(request, plan)).toThrow();
  expect(() => next.claimAction(request)).toThrow();
  expect(() => next.finish(request, 'unknown')).toThrow();
});

it.each(['declined', 'no-target', 'unknown'] as const)('never refunds %s', state => {
  const { ledger } = fixture();
  ledger.initialize(); ledger.claimModel(request); ledger.finish(request, state);
  expect(ledger.read()).toEqual({ state, requestId: request });
  expect(() => ledger.claimModel(other)).toThrow();
});

it('rejects nested spends, stale locks and unrelated or non-persistent stores', () => {
  const { store, owner, ledger } = fixture();
  const unrelated = fixture();
  const memory = new SQLiteStore(); cleanup.push(() => memory.close());
  expect(ledger.owns()).toBe(true);
  expect(commissionLedger(unrelated.store, owner, body).owns()).toBe(false);
  for (const db of [memory, unrelated.store]) expect(() => commissionLedger(db, owner, body).initialize()).toThrow();
  ledger.initialize();
  store.db.transaction(() => expect(() => ledger.claimModel(request)).toThrow())();
  ledger.claimModel(request); ledger.prepare(request, plan);
  store.db.transaction(() => expect(() => ledger.claimAction(request)).toThrow())();
  expect(ledger.read().state).toBe('prepared');
  writeFileSync(owner.lockPath, '{}');
  expect(ledger.owns()).toBe(false);
  expect(() => ledger.claimAction(request)).toThrow();
});

it('does not reissue a preview if a lock object was released then reused', () => {
  const { owner, ledger, store } = fixture();
  ledger.initialize(); ledger.claimModel(request); ledger.prepare(request, plan);
  expect(owner.release()).toBe(true);
  expect(ledger.owns()).toBe(false);
  owner.acquire();
  expect(ledger.owns()).toBe(false);
  expect(() => ledger.claimAction(request)).toThrow();
  expect(() => commissionLedger(store, owner, scope).claimAction(request)).toThrow();
});

it('refuses a spend with a nonpersistent rollback journal', () => {
  const { store, ledger } = fixture();
  ledger.initialize();
  expect(store.db.pragma('journal_mode=MEMORY', { simple: true })).toBe('memory');
  expect(() => ledger.claimModel(request)).toThrow();
});

it.each(['active', 'closing', 'uncertain'] as const)('rejects %s interlock before login, without resetting it', state => {
  const { file, ledger, store } = fixture();
  ledger.initialize(); store.setRuntimeInterlock(state);
  expect(() => assertCommissionDatabase(file, scope)).toThrow();
  expect(store.getRuntimeInterlock()?.status).toBe(state);
  store.setRuntimeInterlock('clean');
  assertCommissionDatabase(file, scope);
});

it('refuses login to a commission database containing preexisting goals', () => {
  const { file, ledger, store } = fixture();
  ledger.initialize();
  store.db.exec(`INSERT INTO goals(goal_id,revision,status,body_context,spec_json,created_at,updated_at)
    VALUES ('g',1,'active','{}','{}','t','t')`);
  expect(() => assertCommissionDatabase(file, scope)).toThrow();
});

it('isolates all stable fields and never creates a missing database on preflight', () => {
  const { file, ledger, store, owner } = fixture();
  ledger.initialize();
  for (const field of Object.keys(scope)) {
    const wrong = { ...scope, [field]: 'different' };
    expect(() => assertCommissionDatabase(file, wrong)).toThrow();
    expect(() => commissionLedger(store, owner, wrong).read()).toThrow();
    expect(() => commissionLedger(store, owner, wrong).initialize()).toThrow();
  }
  expect(() => assertCommissionDatabase(file + '.missing', scope)).toThrow();
  expect(existsSync(file + '.missing')).toBe(false);
});

it.each([
  `UPDATE memory_scope SET value='{}'`,
  `UPDATE memory_scope SET value=json_set(value,'$.state','observed')`,
  `UPDATE memory_scope SET value=json_set(value,'$.untrusted',1)`,
  `INSERT INTO memory_scope VALUES ('player-commission:other','bad')`,
  `CREATE TRIGGER undo AFTER UPDATE ON memory_scope BEGIN UPDATE memory_scope SET value=OLD.value; END`,
  `DELETE FROM schema_migrations WHERE version=9`,
  `DROP TABLE model_turn_checkpoints`,
  `ALTER TABLE memory_scope RENAME TO old; CREATE TABLE memory_scope(key TEXT,value TEXT); INSERT INTO memory_scope SELECT * FROM old`,
])('refuses malformed marked database without repairs: %s', sql => {
  const { file, ledger, store } = fixture();
  ledger.initialize(); store.db.exec(sql);
  expect(hasCommissionMarker(store)).toBe(true);
  expect(() => assertOrdinaryDatabase(file)).toThrow();
  expect(() => assertCommissionDatabase(file, scope)).toThrow();
  expect(() => ledger.claimModel(request)).toThrow();
});

it('does not convert a missing marker into an implicit grant or migrate legacy reads', () => {
  const { file, store, ledger } = fixture();
  ledger.initialize(); store.db.exec('DELETE FROM memory_scope');
  expect(() => ledger.claimModel(request)).toThrow();
  expect(() => assertCommissionDatabase(file, scope)).toThrow();
  store.db.exec('DROP TABLE memory_scope');
  assertOrdinaryDatabase(file);
  expect(() => assertCommissionDatabase(file, scope)).toThrow();
  expect(store.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='memory_scope'").get()).toBeUndefined();
});
