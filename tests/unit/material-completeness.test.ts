import { expect, it } from 'vitest';
import { deriveMaterialHoldings, McChangeTracker, sanitizeMaterials, type MaterialStack } from '../../src/agent/mc-change-summary.js';
import { ManualClock } from '../../src/contracts/index.js';
import { createSimulatedBodyAdapter } from '../../src/fixtures/body-adapter.js';
import { registerObservationProducer } from '../../src/motor/observation-authority.js';

const sixteen = Array.from({ length: 16 }, (_, i) => ({ item: `wood_${String(i).padStart(2,'0')}`, count: 1 }));
const seventeen = [{ item: 'acacia_log', count: 1 }, ...sixteen];
const clock = new ManualClock();
const body = createSimulatedBodyAdapter({ serverProfileId: 'simulated', dimension: 'overworld', connectionEpoch: '1', bodyEpoch: '1', worldGenerationId: 'fixture' }, clock);
const fixture = { context: body.context, source: 'simulated' as const, clock, capabilities: body.capabilities,
  submit: body.submit.bind(body), release: body.release.bind(body), observe: body.observe.bind(body) };
const producer = registerObservationProducer(fixture, clock, 'simulated');
const binding = producer.bind(fixture);
function frame(revision: number, items: MaterialStack[]) {
  const slots = Array<MaterialStack | null>(46).fill(null);
  slots.splice(9, items.length, ...items);
  return producer.sample(binding, {
    ...body.peek!(), source: 'simulated', revision: String(revision),
    inventoryEvidence: { evidence: 'complete', count: items.reduce((n, s) => n + s.count, 0) },
    craftInventory: { origin: 'observed', windowId: 0, slots, revision: String(revision), windowGeneration: '1', workspace: 'inventory-2x2', recipes: [], cursor: null },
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
