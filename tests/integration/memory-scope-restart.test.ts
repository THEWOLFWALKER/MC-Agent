import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SQLiteStore } from '../../src/persistence/store.js';
import { MemoryService } from '../../src/autonomous/memory.js';

// A stable world identity. Connection/body epochs are deliberately absent here: they fence
// *observations*, not durable memory identity, so a reconnect must still read the same history.
const scope = { serverProfileId: 'fixture', accountId: 'acct-a', worldGenerationId: 'world-a', dimensionId: 'overworld' };
const otherWorld = { ...scope, worldGenerationId: 'world-b' };
const otherAccount = { ...scope, accountId: 'acct-b' };
const otherDimension = { ...scope, dimensionId: 'nether' };
// Same stable world, new connection/body epoch. The durable index must still find the place.
const laterBody = { ...scope, connectionEpoch: 'conn-2', bodyEpoch: 'body-2' };
const T0 = '2026-12-18T00:00:00.000Z';
// Ten minutes later: well beyond the 60s freshness window, so a durable place is expired.
const T_LATER = '2026-12-18T00:10:00.000Z';

const dbFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fec-memory-restart-')), 'state.sqlite');

function memory(store: SQLiteStore, now = T0) {
  return new MemoryService(store, [], { utcNow: () => now, nowMono: () => 0, freshnessMaxAgeMs: 60_000 });
}

function verifyBase(service: MemoryService, context: unknown = scope, pose = { x: 4, y: 5 }, evidenceRef = 'frame-1') {
  return service.rememberPlaceFromObservation({
    placeId: 'base', context, observation: { source: 'server-observed', pose, evidenceRef },
  });
}

function cleanup(file: string) { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }

describe('P5.1 durable memory scope and map evidence', () => {
  it('persists a verified place across restart, keeping its evidence source and world isolation', () => {
    const file = dbFile();
    const first = new SQLiteStore(file);
    try {
      const service = memory(first);
      verifyBase(service);
      expect(service.returnToPlaceTarget('base', scope)).toMatchObject({ x: 4, y: 5, freshness: 'current' });
      expect(service.resolvePlace('base', otherWorld)).toBeUndefined();
    } finally { first.close(); }
    const second = new SQLiteStore(file);
    try {
      const restored = memory(second);
      // Reopen proves the durable row and the *source/evidence reference* survive a process restart,
      // not just the coordinates.
      expect(restored.resolvePlace('base', scope)).toMatchObject({
        verificationStatus: 'verified', payload: { x: 4, y: 5, z: 0 },
        provenance: { source: 'server-observed', evidenceRef: 'frame-1', recordedAt: T0 },
      });
      expect(restored.resolvePlace('base', otherWorld)).toBeUndefined();
    } finally { second.close(); cleanup(file); }
  });

  it('rejects an observation with no evidence before writing any place row', () => {
    // This is a *pre-write* guard (memory.ts throws before savePlace): it must leave no map row.
    // It is not a proof of transactional rollback; the mid-transaction cases are below.
    const store = new SQLiteStore(':memory:');
    try {
      const service = memory(store);
      expect(() => service.rememberPlaceFromObservation({
        placeId: 'bad', context: scope,
        observation: { source: 'server-observed', pose: { x: 1, y: 2 } },
      })).toThrow('observation-evidence-required');
      expect(service.resolvePlace('bad', scope)).toBeUndefined();
      expect(store.db.prepare('SELECT COUNT(*) AS n FROM places').get()).toEqual({ n: 0 });
    } finally { store.close(); }
  });

  it('lets a new body in the same world read durable history without treating it as a current observation', () => {
    const file = dbFile();
    const first = new SQLiteStore(file);
    try { verifyBase(memory(first)); } finally { first.close(); }
    const second = new SQLiteStore(file);
    try {
      // Reconnect: same stable world, fresh connection/body epoch. The stable index excludes the
      // body epoch on purpose, so the durable place stays reachable across generations.
      const reconnected = memory(second, T0);
      expect(reconnected.resolvePlace('base', laterBody)).toMatchObject({
        verificationStatus: 'verified', payload: { x: 4, y: 5, z: 0 }, lastVerifiedAt: T0,
      });
      // Reading history never advances the evidence: no new observation is fabricated for this body.
      expect(reconnected.resolvePlace('base', laterBody)?.lastVerifiedAt).toBe(T0);
      expect(reconnected.resolvePlace('base', laterBody)?.revision).toBe(0);
      // Expired: history is still readable, but it can no longer serve as a return target.
      const expired = memory(second, T_LATER);
      expect(expired.resolvePlace('base', laterBody)).toMatchObject({
        verificationStatus: 'verified', freshness: 'stale', payload: { x: 4, y: 5, z: 0 },
      });
      expect(expired.returnToPlaceTarget('base', laterBody)).toBeUndefined();
      expect(expired.resolveReturnToPlace('base', laterBody)).toEqual({ ok: false, reason: 'place-stale' });
      // A usable target requires a *new* observation bound to the current generation.
      expect(expired.verifyPlaceFromObservation('base', laterBody, {
        source: 'server-observed', pose: { x: 6, y: 7 }, evidenceRef: 'frame-new',
      }).lastVerifiedAt).toBe(T_LATER);
      expect(expired.returnToPlaceTarget('base', laterBody)).toMatchObject({ x: 6, y: 7, freshness: 'current' });
    } finally { second.close(); cleanup(file); }
  });

  it('keeps same-named places separate across account and dimension', () => {
    const store = new SQLiteStore(':memory:');
    try {
      const service = memory(store);
      verifyBase(service, scope, { x: 4, y: 5 }, 'ref-a');
      verifyBase(service, otherAccount, { x: 9, y: 9 }, 'ref-b');
      verifyBase(service, otherDimension, { x: -1, y: -1 }, 'ref-n');
      // No bleed: each scope resolves to its own row and its own evidence reference.
      expect(service.resolvePlace('base', scope)).toMatchObject({ payload: { x: 4, y: 5, z: 0 }, provenance: { evidenceRef: 'ref-a' } });
      expect(service.resolvePlace('base', otherAccount)).toMatchObject({ payload: { x: 9, y: 9, z: 0 }, provenance: { evidenceRef: 'ref-b' } });
      expect(service.resolvePlace('base', otherDimension)).toMatchObject({ payload: { x: -1, y: -1, z: 0 }, provenance: { evidenceRef: 'ref-n' } });
    } finally { store.close(); }
  });

  it('persists episodic evidence across restart without authorizing actions', () => {
    const file = dbFile();
    const first = new SQLiteStore(file);
    try {
      memory(first).recordExecutionExperience({
        episodeId: 'episode-1', scope, skillId: 'dig_one', outcome: 'failed', failureClass: 'blocked',
        premises: [{ name: 'target', value: 'stone' }],
        evidence: [{ kind: 'observation', ref: 'frame-2', detail: { block: 'stone' } }],
      });
    } finally { first.close(); }
    const second = new SQLiteStore(file);
    try {
      const restored = memory(second);
      const [item] = restored.queryEpisodic({ scope }).items;
      // Evidence content and its reference survive the restart; history still never authorizes action.
      expect(item).toMatchObject({ episode_id: 'episode-1', authorizesAction: false });
      expect(item.eventRefs).toEqual(['frame-2']);
      expect(item.summary).toMatchObject({
        kind: 'execution-experience', skillId: 'dig_one', outcome: 'failed', failureClass: 'blocked',
        authorizesAction: false, authorizesWorldRule: false,
        evidence: [{ kind: 'observation', ref: 'frame-2', detail: { block: 'stone' } }],
      });
      expect(restored.queryEpisodic({ scope: otherWorld }).items).toHaveLength(0);
      expect(restored.queryEpisodic({ scope: otherDimension }).items).toHaveLength(0);
    } finally { second.close(); cleanup(file); }
  });

  it('rolls back a place write through MemoryService when the scope index write fails mid-transaction', () => {
    // Goes through MemoryService (not the store-level place-atomic fixture): a second connection
    // observes only committed rows while a TEMP trigger on the write connection aborts the scope
    // update, so a real mid-transaction failure must leave no place and no scope row.
    const file = dbFile();
    const store = new SQLiteStore(file);
    const reader = new SQLiteStore(file, { readonly: true });
    try {
      const service = memory(store);
      verifyBase(service);
      const places = () => reader.db.prepare('SELECT place_id, payload_json, revision FROM places ORDER BY place_id').all();
      const scopeRows = () => reader.db.prepare('SELECT key, value FROM memory_scope').all();
      const beforePlaces = places();
      const beforeScope = scopeRows();
      store.db.exec(`CREATE TEMP TRIGGER fail_scope_update BEFORE UPDATE ON memory_scope BEGIN SELECT RAISE(ABORT, 'fixture-scope-failure'); END;`);
      store.db.exec(`CREATE TEMP TRIGGER fail_scope_insert BEFORE INSERT ON memory_scope BEGIN SELECT RAISE(ABORT, 'fixture-scope-failure'); END;`);
      expect(() => service.rememberPlaceFromObservation({
        placeId: 'base', context: scope, observation: { source: 'server-observed', pose: { x: 7, y: 8 }, evidenceRef: 'frame-update' },
      })).toThrow('fixture-scope-failure');
      expect(() => service.rememberPlaceFromObservation({
        placeId: 'new', context: scope, observation: { source: 'server-observed', pose: { x: 1, y: 2 }, evidenceRef: 'frame-insert' },
      })).toThrow('fixture-scope-failure');
      expect(places()).toEqual(beforePlaces);
      expect(scopeRows()).toEqual(beforeScope);
    } finally { reader.close(); store.close(); }
    const reopened = new SQLiteStore(file);
    try {
      const restored = memory(reopened);
      expect(restored.resolvePlace('base', scope)).toMatchObject({ payload: { x: 4, y: 5, z: 0 }, revision: 0 });
      expect(restored.resolvePlace('new', scope)).toBeUndefined();
    } finally { reopened.close(); cleanup(file); }
  });

  it('rolls back an episode write through MemoryService when the scope index write fails mid-transaction', () => {
    // Episodes are written to the same `memory_scope` index as places, so the same mid-transaction
    // failure must not leave a half-written episode behind after a reopen.
    const file = dbFile();
    const store = new SQLiteStore(file);
    const reader = new SQLiteStore(file, { readonly: true });
    try {
      const service = memory(store);
      const episodes = () => reader.db.prepare('SELECT episode_id FROM episodes').all();
      const scopeRows = () => reader.db.prepare('SELECT key, value FROM memory_scope').all();
      store.db.exec(`CREATE TEMP TRIGGER fail_scope_episode BEFORE INSERT ON memory_scope BEGIN SELECT RAISE(ABORT, 'fixture-scope-failure'); END;`);
      expect(() => service.recordExecutionExperience({
        episodeId: 'episode-half', scope, skillId: 'dig_one', outcome: 'failed', failureClass: 'blocked',
        premises: [{ name: 'target', value: 'stone' }], evidence: [{ kind: 'observation', ref: 'frame-2' }],
      })).toThrow('fixture-scope-failure');
      expect(episodes()).toEqual([]);
      expect(scopeRows()).toEqual([]);
    } finally { reader.close(); store.close(); }
    const reopened = new SQLiteStore(file);
    try {
      expect(memory(reopened).queryEpisodic({ scope }).items).toHaveLength(0);
    } finally { reopened.close(); cleanup(file); }
  });

  it('commits the place before invoking onSaved, so a callback failure is not a rollback', () => {
    // The save hook runs after the immediate transaction commits: a throwing hook cannot undo the
    // durable write. This documents the commit boundary rather than treating the hook as a fence.
    const file = dbFile();
    const store = new SQLiteStore(file);
    try {
      const service = memory(store);
      expect(() => service.rememberPlace(
        { placeId: 'draft', context: scope, payload: { x: 1, y: 2 } },
        () => { throw new Error('save-hook-failed'); },
      )).toThrow('save-hook-failed');
      expect(service.resolvePlace('draft', scope)).toMatchObject({ payload: { x: 1, y: 2 } });
    } finally { store.close(); }
    const reopened = new SQLiteStore(file);
    try {
      expect(memory(reopened).resolvePlace('draft', scope)).toMatchObject({ payload: { x: 1, y: 2 } });
    } finally { reopened.close(); cleanup(file); }
  });
});
