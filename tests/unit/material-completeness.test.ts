import { expect, it } from 'vitest';
import { PlayerInventory } from '../../src/adapters/minecraft/inventory.js';
import { deriveMaterialHoldings, McChangeTracker, sanitizeMaterials, type MaterialStack } from '../../src/agent/mc-change-summary.js';
import { ManualClock } from '../../src/contracts/index.js';
import { createSimulatedBodyAdapter } from '../../src/fixtures/body-adapter.js';
import type { CraftInventory, WorldObservation } from '../../src/motor/contracts.js';
import { registerObservationProducer } from '../../src/motor/observation-authority.js';

const sixteen = Array.from({ length: 16 }, (_, i) => ({ item: `wood_${String(i).padStart(2,'0')}`, count: 1 }));
const seventeen = [{ item: 'acacia_log', count: 1 }, ...sixteen];
const clock = new ManualClock();
const body = createSimulatedBodyAdapter({ serverProfileId: 'simulated', dimension: 'overworld', connectionEpoch: '1', bodyEpoch: '1', worldGenerationId: 'fixture' }, clock);
const fixture = { context: body.context, source: 'simulated' as const, clock, capabilities: body.capabilities,
  submit: body.submit.bind(body), release: body.release.bind(body), observe: body.observe.bind(body) };
const producer = registerObservationProducer(fixture, clock, 'simulated');
const binding = producer.bind(fixture);
function frame(revision: number, items: MaterialStack[], edit?: (slots: (MaterialStack | null)[]) => void,
  craft?: Partial<CraftInventory>, window?: WorldObservation['window']) {
  const slots = Array<MaterialStack | null>(46).fill(null);
  slots.splice(9, items.length, ...items);
  edit?.(slots);
  return producer.sample(binding, {
    ...body.peek!(), source: 'simulated', revision: String(revision), window,
    inventoryEvidence: { evidence: 'complete', count: items.reduce((n, s) => n + s.count, 0) },
    craftInventory: { origin: 'observed', windowId: 0, slots, revision: String(revision), windowGeneration: '1', workspace: 'inventory-2x2', recipes: [], cursor: null, ...craft },
  });
}

for (const path of ['candidate', 'craft', 'direct'] as const) {
  it(`${path}: inserting/removing a seventeenth id cannot lose or regain the sixteenth`, () => {
    const tracker = new McChangeTracker();
    function sample(rev: number, items: MaterialStack[]) {
      const observation = frame(rev, items);
      const materials = path === 'direct' ? { state: 'complete' as const, items }
        : deriveMaterialHoldings(path === 'craft' ? undefined : items, observation);
      return tracker.summarize({ available: true, trusted: true, observation, materials });
    }
    expect(sample(1, sixteen).materials).toEqual({ state: 'complete', items: sixteen });
    const expanded = sample(2, seventeen), restored = sample(3, sixteen);
    for (const summary of [expanded, restored]) {
      expect.soft(summary.items.filter(item => item.kind === 'material-changed')).toEqual([]);
    }
    expect(expanded.materials?.state).toBe('unknown');
    expect(restored.materials).toEqual({ state: 'complete', items: sixteen });
    expect(sample(4, sixteen.slice(0,-1)).items).toContainEqual(expect.objectContaining({
      kind: 'material-changed', item: 'wood_15', previousCount: 1, count: 0,
    }));
  });
}

it.each(['1_hidden', '_hidden', 'x'.repeat(65)])('keeps an unrepresentable candidate stack unknown: %s', item => {
  const bag = new PlayerInventory(() => item);
  bag.reset({ windowId: 0, stateId: 1, carriedItem: { itemCount: 0 },
    items: Array.from({ length: 46 }, (_, slot) => slot === 9 ? { itemId: 1, itemCount: 2 } : { itemCount: 0 }) });
  const slots = bag.read()!;
  expect(slots).toEqual([{ slot: 9, item, count: 2 }]);
  // Even a usable craft fallback cannot overwrite the candidate projection.
  expect(deriveMaterialHoldings(slots, frame(1, [{ item: 'stick', count: 2 }])).state).toBe('unknown');
});

it.each(['candidate', 'craft'])('%s: an omitted stack is neither a loss nor a gain on recovery', path => {
  const tracker = new McChangeTracker();
  const sample = (revision: number, item: string) => {
    const items = [{ item: 'stone', count: 1 }, { item, count: 2 }];
    const observation = frame(revision, items);
    const materials = deriveMaterialHoldings(path === 'craft' ? undefined : items, observation);
    return tracker.summarize({ available: true, trusted: true, observation, materials });
  };
  expect(sample(1, 'dirt').materials?.state).toBe('complete');
  const missing = sample(2, '_unlisted');
  expect(missing.materials).toEqual({ state: 'unknown', reason: 'materials-unavailable' });
  expect(JSON.stringify(missing)).not.toContain('_unlisted');
  const restored = sample(3, 'dirt');
  expect(restored.materials?.state).toBe('complete');
  for (const summary of [missing, restored]) {
    expect(summary.items.filter(event => event.kind === 'material-changed')).toEqual([]);
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(2048);
  }
  expect(sample(4, 'stick').items).toContainEqual(expect.objectContaining({ item: 'dirt', count: 0, previousCount: 2 }));
});

it('requires a whole craft window with explicit empty slots and reconciles candidate totals', () => {
  expect(deriveMaterialHoldings(undefined, frame(1, []))).toEqual({ state: 'complete', items: [] });
  expect(deriveMaterialHoldings(undefined, frame(2, [], slots => { slots.pop(); })).state).toBe('unknown');
  expect(deriveMaterialHoldings(undefined, frame(3, [], slots => { delete slots[9]; })).state).toBe('unknown');
  expect(deriveMaterialHoldings([], frame(4, [{ item: 'dirt', count: 1 }]))).toEqual({ state: 'unknown', reason: 'materials-total-mismatch' });
});

it.each([0, 1, 2, 3, 4])('does not substitute recipe slot %i for a missing held stack with the same count', index => {
  const observation = frame(1, [{ item: 'dirt', count: 1 }], slots => {
    slots[9] = null;
    slots[index] = { item: 'diamond', count: 1 };
  });
  expect(deriveMaterialHoldings(undefined, observation).state).toBe('unknown');
});

it('limits each player stack to 64, not the total held across equipment and storage', () => {
  const stack = { item: 'stone', count: 64 };
  const observation = frame(1, [stack, stack, stack], slots => {
    slots[5] = stack; slots[45] = stack;
    slots[10] = null; slots[11] = null;
  });
  expect(deriveMaterialHoldings(undefined, observation)).toEqual({ state: 'complete', items: [{ item: 'stone', count: 192 }] });
  const storageTotalOnly = frame(2, [stack], slots => { slots[8] = { item: 'boots', count: 1 }; });
  expect(deriveMaterialHoldings(undefined, storageTotalOnly)).toEqual({ state: 'unknown', reason: 'materials-total-mismatch' });
  expect(deriveMaterialHoldings(undefined, frame(2, [{ item: 'stone', count: 65 }])).state).toBe('unknown');
});

it('rejects a wrong workspace, noncanonical revisions or an open external window', () => {
  const items = [{ item: 'stone', count: 1 }];
  for (const craft of [{ workspace: 'workbench' }, { windowGeneration: '01' }, { revision: 'old' }, { windowId: 1 }]) {
    expect(deriveMaterialHoldings(undefined, frame(1, items, undefined, craft)).state).toBe('unknown');
  }
  const external = frame(2, items, undefined, undefined, { open: true, pos: { x: 0, y: 1, z: 0 }, revision: '8' });
  expect(deriveMaterialHoldings(undefined, external).state).toBe('unknown');
});

it('aggregates duplicate slots before the limit and preserves truly empty holdings', () => {
  const items = [...sixteen, { item: 'wood_15', count: 2 }];
  expect(deriveMaterialHoldings(items, frame(1, items))).toEqual({ state: 'complete', items: [...sixteen.slice(0,-1), { item: 'wood_15', count: 3 }] });
  expect(deriveMaterialHoldings([], frame(2, []))).toEqual({ state: 'complete', items: [] });
  expect(sanitizeMaterials(seventeen)).toEqual(seventeen.slice(0,16));
});

it('never labels a byte-trimmed prefix complete or lets packing erase the actual observed baseline', () => {
  const tracker = new McChangeTracker();
  const sample = (revision: number, items: MaterialStack[], maxBytes: number) => tracker.summarize({
    available: true, trusted: true, observation: frame(revision, items), materials: { state: 'complete', items }, maxBytes,
  });
  const small = sample(1, sixteen, 650);
  expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThanOrEqual(650);
  expect(small).toMatchObject({ truncated: true, materials: { state: 'unknown', reason: 'byte-cap-materials' } });
  expect(sample(2, sixteen.slice(0,-1), 2048).items).toContainEqual(expect.objectContaining({ kind: 'material-changed', item: 'wood_15', previousCount: 1, count: 0 }));
  const floor = sample(3, sixteen, 256);
  expect(Buffer.byteLength(JSON.stringify(floor))).toBeLessThanOrEqual(256);
  expect(floor.materials).toBeUndefined();
});
