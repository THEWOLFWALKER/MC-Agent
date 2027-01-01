import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { open } from './commission-port-fixture.js';
import { canonicalJson, canonicalScopeKey } from '../../src/contracts/context.js';
import { createCommissionRuntime, isCommissionRuntime, isFixedCommissionRuntime } from '../../src/execution/factory.js';
import { RuntimeOwnershipLock } from '../../src/execution/ownership.js';
import { assertCommissionDatabase, assertCommissionMarker, assertOrdinaryDatabase, commissionLedger } from '../../src/persistence/player-commission.js';
import { SQLiteStore } from '../../src/persistence/store.js';

const scope = { serverProfileId: 'minecraft-26.1-candidate', accountId: 'Observer', worldGenerationId: 'offline', dimensionId: 'minecraft:overworld' };
const plan = { block: 'dirt' as const, target: { x: 1, y: 5, z: 0 }, from: { x: 0, y: 5, z: 0 }, stand: { x: 0, y: 5, z: 0 }, dirtBefore: 9 };
const fixedKey = 'player-commission:fixed:v1', modelKey = 'player-commission:v1';
const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });
function fixture() {
  const prefix = join(realpathSync(tmpdir()), 'fixed-ledger-test-');
  const root = mkdtempSync(prefix), file = join(root, 'test.sqlite');
  cleanup.push(() => {
    if (!root.startsWith(prefix) || realpathSync(root) !== root) throw Error('fixture-path');
    rmSync(root, { recursive: true });
  });
  const reopen = () => {
    const lock = new RuntimeOwnershipLock(file); lock.acquire();
    const store = new SQLiteStore(file), db = store.db;
    const close = () => { if (db.open) store.close(); lock.release(); };
    cleanup.push(close);
    const fixed = commissionLedger(store, lock, scope, 'fixed'), model = commissionLedger(store, lock, scope);
    const row = () => db.prepare("SELECT key,value FROM memory_scope WHERE key GLOB 'player-commission:*'").get() as { key: string; value: string };
    return { lock, store, db, fixed, model, close, row };
  };
  return { file, reopen, ...reopen() };
}
it.each(['fixed', undefined] as const)('checks a raw stopped marker for %s against its exact scope and mode', mode => {
  const { fixed, model, row } = fixture();
  (mode ? fixed : model).initialize();
  const { key, value } = row();
  assertCommissionMarker(key, value, scope, mode);
  expect(() => assertCommissionMarker(key, value, scope, mode ? undefined : 'fixed')).toThrow();
  expect(() => assertCommissionMarker(key, value, { ...scope, accountId: 'other' }, mode)).toThrow();
  expect(() => assertCommissionMarker(key, value + ' ', scope, mode)).toThrow();
  expect(() => assertCommissionMarker(Buffer.from(key), value, scope, mode)).toThrow();
  expect(() => assertCommissionMarker(key, Buffer.from(value), scope, mode)).toThrow();
});
it('isolates the fixed preview debit from model intent and allows only one action', () => {
  const { file, fixed, model, row, store, lock } = fixture(), id = randomUUID();
  fixed.initialize();
  expect(row().key).toBe(fixedKey);
  const marker = JSON.parse(row().value);
  expect(marker).toEqual({ version: 1, fixed: true, scopeKey: expect.stringMatching(/^[a-f0-9]{64}$/), state: 'ready' });
  expect(marker.scopeKey).not.toBe(canonicalScopeKey(scope));
  assertCommissionDatabase(file, scope, 'fixed');
  expect(() => assertCommissionDatabase(file, scope)).toThrow();
  expect(() => assertOrdinaryDatabase(file)).toThrow();
  expect(() => model.initialize()).toThrow(); expect(() => model.read()).toThrow();
  expect(() => fixed.claimModel(id)).toThrow(); expect(() => model.claimFixed(id)).toThrow();
  const rival = commissionLedger(store, lock, scope, 'fixed');
  fixed.claimFixed(id);
  const reader = new SQLiteStore(file, { readonly: true });
  try { expect(reader.db.prepare("SELECT json_extract(value,'$.state') FROM memory_scope WHERE key=?").pluck().get(fixedKey)).toBe('fixed'); }
  finally { reader.close(); }
  expect(() => rival.claimFixed(id)).toThrow(); expect(() => rival.claimFixed(randomUUID())).toThrow();
  expect(() => fixed.finish(id, 'declined')).toThrow(); expect(() => fixed.claimAction(id)).toThrow();
  expect(fixed.read()).toEqual({ state: 'fixed', requestId: id });
  fixed.prepare(id, plan); expect(() => rival.claimAction(randomUUID())).toThrow();
  fixed.claimAction(id); expect(() => rival.claimAction(id)).toThrow();
  fixed.finish(id, 'observed'); expect(() => fixed.finish(id, 'unknown')).toThrow();
  expect(fixed.read()).toEqual({ state: 'observed', requestId: id, plan });
});
it('keeps model data byte-compatible and rejects a renamed or relabelled row in either direction', () => {
  const { file, fixed, model, row, db } = fixture();
  model.initialize();
  const expected = { version: 1, state: 'ready', scopeKey: canonicalScopeKey(scope) };
  expect(row()).toEqual({ key: modelKey, value: canonicalJson(expected) });
  expect(() => model.claimFixed(randomUUID())).toThrow(); expect(() => fixed.initialize()).toThrow();
  expect(() => assertCommissionDatabase(file, scope, 'fixed')).toThrow();
  for (const value of [expected, { ...expected, fixed: true }]) {
    db.prepare("UPDATE memory_scope SET key=?,value=? WHERE key GLOB 'player-commission:*'").run(fixedKey, canonicalJson(value));
    expect(() => fixed.read()).toThrow(); expect(() => model.read()).toThrow();
  }
});
it('rejects duplicate markers, changed keys, malformed, mixed and cross-scope records without repair', () => {
  const { file, fixed, model, row, db } = fixture();
  fixed.initialize(); fixed.claimFixed(randomUUID());
  const raw = row().value, data = JSON.parse(raw);
  expect(() => assertCommissionDatabase(file, { ...scope, worldGenerationId: 'other' }, 'fixed')).toThrow();
  db.prepare('INSERT INTO memory_scope(key,value) VALUES (?,?)').run(modelKey, raw);
  expect(() => fixed.read()).toThrow(); expect(() => model.read()).toThrow();
  db.prepare('DELETE FROM memory_scope WHERE key=?').run(modelKey);
  for (const [key, value] of [[modelKey, raw], [fixedKey, raw + ' '], [fixedKey, canonicalJson({ ...data, fixed: false })],
    [fixedKey, canonicalJson({ ...data, state: 'declined' })], [fixedKey, canonicalJson({ ...data, state: 'model' })]]) {
    db.prepare("UPDATE memory_scope SET key=?,value=? WHERE key GLOB 'player-commission:*'").run(key, value);
    expect(() => fixed.read()).toThrow(); expect(() => model.read()).toThrow();
    expect(() => fixed.claimFixed(randomUUID())).toThrow(); expect(row()).toEqual({ key, value });
  }
});
it.each(['fixed','prepared','spent','unknown','no-target','observed'] as const)('does not refund or resume %s on reopen', stage => {
  const { fixed, close, reopen } = fixture(), id = randomUUID();
  fixed.initialize(); fixed.claimFixed(id);
  if (['prepared','spent','observed'].includes(stage)) fixed.prepare(id, plan);
  if (stage === 'spent' || stage === 'observed') fixed.claimAction(id);
  if (stage === 'unknown' || stage === 'no-target' || stage === 'observed') fixed.finish(id, stage);
  close(); const next = reopen();
  expect(next.fixed.read().state).toBe(stage); expect(() => next.model.read()).toThrow();
  expect(() => next.fixed.initialize()).toThrow(); expect(() => next.fixed.claimFixed(id)).toThrow();
  expect(() => next.fixed.prepare(id, plan)).toThrow(); expect(() => next.fixed.claimAction(id)).toThrow();
  expect(() => next.fixed.finish(id, 'unknown')).toThrow();
});
it('refuses unknown mode values before reserving a DB or silently defaulting to model', async () => {
  const f = fixture();
  const bad = 'unknown' as 'fixed';
  expect(() => commissionLedger(f.store, f.lock, scope, bad)).toThrow();
  f.model.initialize(); expect(() => assertCommissionDatabase(f.file, scope, bad)).toThrow();
  const file = f.file + '.other';
  const settings = { root: '/unavailable', username: 'Observer', world: 'offline', port: 12345, maxDigs: 1, materials: ['dirt','grass_block'] };
  await expect(createCommissionRuntime(file, settings, true, bad)).rejects.toThrow();
  expect(existsSync(file)).toBe(false);
  const mixed = { ...settings, apiKeyFile: undefined };
  await expect(createCommissionRuntime(file, mixed, true, 'fixed')).rejects.toThrow('player-commission-configuration-invalid');
  expect(existsSync(file)).toBe(false);
});
it('revokes the dedicated ledger when a second file name links to its original private database', () => {
  const { file, fixed } = fixture(); fixed.initialize();
  linkSync(file, file + '.alias');
  expect(fixed.owns()).toBe(false);
  expect(() => fixed.claimFixed(randomUUID())).toThrow();
});
it('only trusts the original fixed assembly, control, candidate port, store and ownership acquisition', async () => {
  // The existing synthetic candidate helper installs the isolated loader and
  // packet source. Retire its initial connection before the production factory.
  const f = await open({ factory: true });
  const original = f.runtime!;
  expect(isCommissionRuntime(original, f.port)).toBe(true);
  expect(isFixedCommissionRuntime(original)).toBe(false); expect(isFixedCommissionRuntime(original.control, f.port)).toBe(false);
  await original.close();
  await expect(createCommissionRuntime(join(f.root, 'test.sqlite'), f.settings, false, 'fixed')).rejects.toThrow();
  const file = join(f.root, 'fixed.sqlite');
  const { runtime, port } = await createCommissionRuntime(file, f.settings, true, 'fixed');
  const control = runtime.control;
  try {
    for (const subject of [runtime, control]) {
      expect(isCommissionRuntime(subject, port)).toBe(true);
      expect(isFixedCommissionRuntime(subject)).toBe(true); expect(isFixedCommissionRuntime(subject, port)).toBe(true);
      expect(isFixedCommissionRuntime(subject, f.port)).toBe(false);
    }
    expect(isFixedCommissionRuntime({ ...runtime }, port)).toBe(false);
    expect(isFixedCommissionRuntime(Object.create(control), port)).toBe(false);
    expect(runtime.providerSession).toBeUndefined(); expect(runtime.providerMetadata.networkEnabled).toBe(false);
    const ledger = commissionLedger(runtime.store, runtime.ownership!, runtime.bridge.context, 'fixed');
    expect(ledger.read()).toEqual({ state: 'ready' });
    const id = randomUUID(); ledger.claimFixed(id);
    expect(isFixedCommissionRuntime(runtime, port)).toBe(true);
    for (const [property, replacement] of Object.entries({ control: original.control, bodyAdapter: original.bodyAdapter, store: original.store, bridge: original.bridge })) {
      const saved = Reflect.get(runtime, property);
      try {
        Reflect.set(runtime, property, replacement);
        expect(isFixedCommissionRuntime(runtime, port)).toBe(false); expect(isFixedCommissionRuntime(control)).toBe(false);
      } finally { Reflect.set(runtime, property, saved); }
    }
    expect(runtime.ownership!.release()).toBe(true); runtime.ownership!.acquire();
    expect(isFixedCommissionRuntime(runtime, port)).toBe(false); expect(isFixedCommissionRuntime(control)).toBe(false);
  } finally { port.revoke(); await runtime.close(); }
  expect(isCommissionRuntime(runtime)).toBe(true); expect(isCommissionRuntime(control)).toBe(true);
  expect(isFixedCommissionRuntime(runtime)).toBe(false);
  await expect(createCommissionRuntime(file, f.settings, false)).rejects.toThrow();
  expect(f.wire).not.toHaveBeenCalled();
});
