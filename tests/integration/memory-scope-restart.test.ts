import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SQLiteStore } from '../../src/persistence/store.js';
import { MemoryService } from '../../src/autonomous/memory.js';

const scope = { serverProfileId: 'fixture', accountId: 'acct-a', worldGenerationId: 'world-a', dimensionId: 'overworld' };
const otherEpoch = { ...scope, worldGenerationId: 'world-b' };
const dbFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fec-memory-restart-')), 'state.sqlite');

function memory(store: SQLiteStore, now = '2026-12-18T00:00:00.000Z') {
  return new MemoryService(store, [], { utcNow: () => now, nowMono: () => 0, freshnessMaxAgeMs: 60_000 });
}

describe('P5.1 durable memory scope and map evidence', () => {
  it('persists a verified place across restart while isolating world scope', () => {
    const file = dbFile();
    const first = new SQLiteStore(file);
    try {
      const service = memory(first);
      service.rememberPlace({ placeId: 'base', context: scope, payload: { x: 4, y: 5 }, provenance: { source: 'model' } });
      service.verifyPlaceFromObservation('base', scope, {
        source: 'server-observed', pose: { x: 4, y: 5 }, evidenceRef: 'frame-1',
      });
      expect(service.returnToPlaceTarget('base', scope)).toMatchObject({ x: 4, y: 5, freshness: 'current' });
      expect(service.resolvePlace('base', otherEpoch)).toBeUndefined();
    } finally { first.close(); }
    const second = new SQLiteStore(file);
    try {
      const restored = memory(second);
      expect(restored.resolvePlace('base', scope)).toMatchObject({ verificationStatus: 'verified', payload: { x: 4, y: 5 } });
      expect(restored.resolvePlace('base', otherEpoch)).toBeUndefined();
    } finally { second.close(); fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  });

  it('keeps failed observation transactions from creating partial map rows', () => {
    const store = new SQLiteStore(':memory:');
    try {
      const service = memory(store);
      expect(() => service.rememberPlaceFromObservation({
        placeId: 'bad', context: scope,
        observation: { source: 'server-observed', pose: { x: 1, y: 2 } },
      })).toThrow('observation-evidence-required');
      expect(service.resolvePlace('bad', scope)).toBeUndefined();
    } finally { store.close(); }
  });

  it('records episodic evidence in the same scope without authorizing actions', () => {
    const store = new SQLiteStore(':memory:');
    try {
      const service = memory(store);
      service.recordExecutionExperience({
        episodeId: 'episode-1', scope, skillId: 'dig_one', outcome: 'failed', failureClass: 'blocked',
        premises: [{ name: 'target', value: 'stone' }], evidence: [{ kind: 'observation', ref: 'frame-2' }],
      });
      expect(service.queryEpisodic({ scope }).items).toMatchObject([{ episode_id: 'episode-1', authorizesAction: false }]);
      expect(service.queryEpisodic({ scope: otherEpoch }).items).toHaveLength(0);
    } finally { store.close(); }
  });
});
