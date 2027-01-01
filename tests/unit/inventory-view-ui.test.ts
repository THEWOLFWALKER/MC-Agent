import { describe, expect, it } from 'vitest';
import * as client from '../../web/src/api.js';

const context = { serverProfileId: 'minecraft-26.1-candidate', accountId: 'player', worldGenerationId: 'world',
  dimension: 'minecraft:overworld', connectionEpoch: 'c1', bodyEpoch: 'b1' };
const status = { state: 'running', paused: false, stopping: false, session: { state: 'running' }, context, inventory: 65,
  observation: { source: 'observed-server', freshness: 'current', gap: false, revision: 'r1', mode: '3d', threeDimensional: true } };
const items = [{ item: 'oak_log', count: 65 }];
const inventoryView = { state: 'complete', revision: 'r2', scope: 'player-5-45', items };
const result = { ...status, inventoryView, observation: { ...status.observation, revision: 'r2' } };

describe('inventory presentation boundary', () => {
  it('reopens only after an accepted resync and a healthy same-scope HTTP read (not the old total)', () => {
    const scope = client.inventoryScope(context);
    expect(client.inventoryResynced(undefined, status, context.serverProfileId)).toBe(false);
    expect(client.inventoryResynced(scope, status, 'simulated')).toBe(false);
    expect(client.inventoryResynced(scope, { ...status, paused: true }, context.serverProfileId)).toBe(false);
    expect(client.inventoryResynced(scope, { ...status, context: { ...context, connectionEpoch: 'new' } }, context.serverProfileId)).toBe(false);
    expect(client.inventoryResynced(scope, { ...status, inventory: 7 }, context.serverProfileId)).toBe(true);
  });
  it('accepts a newer frame only with its own matching revision and total', () => {
    expect(client.inventoryItems(result, client.inventoryKey(status))).toEqual(items);
    for (const patch of [{ inventory: 64 }, { observation: status.observation }, { inventoryView: { state: 'unknown' } },
      { inventoryView: { ...inventoryView, scope: 'container' } }, { inventoryView: { ...inventoryView, truncated: true } }]) {
      expect(client.inventoryItems({ ...result, ...patch }, client.inventoryKey(status))).toBeUndefined();
    }
  });
  it('rejects each missing or switched identity field, including same-world reconnect', () => {
    for (const field of Object.keys(context)) {
      expect(client.inventoryKey({ ...status, context: { ...context, [field]: '' } })).toBeUndefined();
      expect(client.inventoryItems({ ...result, context: { ...context, [field]: 'changed' } }, client.inventoryKey(status))).toBeUndefined();
    }
  });
  it('does not use stale, paused, gapped or malformed status', () => {
    for (const patch of [{ state: 'closed' }, { paused: true }, { stopping: true }, { session: { state: 'suspended' } },
      { inventory: undefined }, { inventory: -1 }, { inventory: 2625 }, { inventory: 1.5 },
      ...[{ gap: true }, { freshness: 'stale' }, { source: 'simulated' }, { revision: 'unknown' }, { error: 'read' }]
        .map(change => ({ observation: { ...status.observation, ...change } }))]) {
      expect(client.inventoryKey({ ...status, ...patch })).toBeUndefined();
    }
    expect(client.inventoryItems(null, undefined)).toBeUndefined();
  });
  it('does not treat a redaction placeholder or conflicting same-frame body as identity evidence', () => {
    expect(client.inventoryKey({ ...status, context: { ...context, accountId: '[REDACTED]' } })).toBeUndefined();
    for (const body of [{ revision: 'r3' }, { gap: true }, { dimension: 'minecraft:the_nether' },
      { context: { ...context, accountId: 'other' } }, { source: 'simulated' }, { freshness: 'stale' }]) {
      expect(client.inventoryItems({ ...result, body }, client.inventoryKey(status))).toBeUndefined();
    }
    expect(client.inventoryItems({ ...result, body: { ...result.observation, context, dimension: context.dimension } }, client.inventoryKey(status))).toEqual(items);
  });
  it('distinguishes verified empty from incomplete, duplicate, or impossible holdings', () => {
    const read = (inventory: number, list: unknown) => client.inventoryItems(
      { ...result, inventory, inventoryView: { ...inventoryView, items: list } }, client.inventoryKey({ ...status, inventory }));
    expect(read(0, [])).toEqual([]);
    expect(read(0, [{ item: 'stone', count: 0 }])).toBeUndefined();
    expect(read(1, [])).toBeUndefined();
    expect(read(2, [null])).toBeUndefined();
    expect(read(1, [{ item: '<x>', count: 1 }])).toBeUndefined();
    expect(read(130, [...items, ...items])).toBeUndefined();
    expect(read(1, [{ item: 'stone', count: 1, slot: 7 }])).toBeUndefined();
    const full = Array.from({ length: 41 }, (_, i) => ({ item: `block_${i}`, count: 1 }));
    expect(read(41, full)).toEqual(full);
    expect(read(42, [...full, { item: 'stone', count: 1 }])).toBeUndefined();
    expect(read(105, [...full.slice(1), ...items])).toBeUndefined();
  });
});
