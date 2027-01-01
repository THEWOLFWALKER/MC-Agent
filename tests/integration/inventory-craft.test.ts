import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { ManualClock } from '../../src/contracts/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { createSimulatedBodyAdapter } from '../../src/fixtures/body-adapter.js';
import type { BodyAdapter, WorldObservation } from '../../src/motor/contracts.js';
import { registerObservationProducer } from '../../src/motor/observation-authority.js';

// Independent, hand-counted simulation frames. No body receipt is observation evidence.
const cases = [
  { recipe: 'oak_planks', input: 'oak_log', before: 3, remaining: 2, grid: [1], output: 4 },
  { recipe: 'stick', input: 'oak_planks', before: 8, remaining: 6, grid: [1, 3], output: 4 },
  { recipe: 'crafting_table', input: 'oak_planks', before: 4, remaining: 0, grid: [1, 2, 3, 4], output: 1 },
  { recipe: 'birch_planks', input: 'birch_log', before: 1, remaining: 0, grid: [4], output: 4 },
  { recipe: 'stick', input: 'spruce_planks', before: 2, remaining: 0, grid: [2, 4], output: 4 },
] as const;
const open: ReturnType<typeof createRuntime>[] = [];
afterEach(() => { while (open.length) open.pop()!.close(); });

function fixture(defect = '', spec: typeof cases[number] = cases[1], db?: string) {
  const bridge = new FakeClientBridge();
  const clock = new ManualClock();
  const base = createSimulatedBodyAdapter(bridge.context, clock);
  const frame = base.peek!();
  const writes: string[] = [];
  const takes: string[] = [];
  let phase: 'before' | 'preview' | 'after' = 'before';
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const source = defect === 'synthetic' ? 'synthetic' : 'simulated';
  const body: BodyAdapter = {
    context: bridge.context, clock, source, capabilities: { ...base.capabilities, inventoryCraft: defect !== 'disabled' },
    submit: base.submit.bind(base), release: base.release.bind(base),
    peek: () => sample(), observe: async () => sample(true),
    craftInventory: async (recipe, options) => {
      if (defect === 'skip') return;
      options.beforeDispatch();
      writes.push(options.commandId);
      if (defect === 'repeat') options.beforeDispatch();
      if (defect === 'swallowed-repeat') {
        try { options.beforeDispatch(); } catch { /* non-cooperative adapter */ }
      }
      if (defect === 'hold') await held;
      if (defect === 'receipt-only') return;
      phase = 'preview'; clock.advance(5);
      if (defect !== 'skip-preview') options.beforeTake(sample(true));
      if (defect === 'double-take') options.beforeTake(sample(true));
      takes.push(recipe.target);
      phase = 'after';
      if (defect !== 'time') clock.advance(5);
      if (defect === 'rebind') binding = producer.bind({});
    },
  };
  if (defect === 'missing') delete body.craftInventory;
  const producer = registerObservationProducer(body, clock, source);
  let binding = producer.bind(body);
  function sample(read = false): WorldObservation {
    const pre = phase === 'before', preview = phase === 'preview', post = phase === 'after';
    const revision = post && defect === 'old-read' && !read ? '13' : pre ? '10' : preview || defect === 'old' ? '11' : '12';
    const slots = Array<{ item: string; count: number } | null>(46).fill(null);
    const input = pre ? defect === 'short' ? 1 : spec.before : spec.remaining;
    if (input) slots[9] = { item: spec.input, count: input + Number(post && defect === 'under-consumed') };
    slots[10] = { item: post && defect === 'foreign' ? 'stone' : 'dirt', count: 1 };
    slots[36] = { item: spec.recipe, count: post && defect !== 'no-output' ? 1 + spec.output : 1 };
    if (defect === 'relocated') {
      slots[42] = slots[9]!; slots[9] = null;
      if (pre) { slots[29] = { item: spec.input, count: 1 }; slots[42]!.count--; }
    }
    if (defect === 'multiple') slots[11] = { item: 'birch_planks', count: 2 };
    if (preview) {
      for (const i of spec.grid) slots[i] = { item: spec.input, count: 1 };
      if (defect === 'horizontal') { slots[2] = slots[3]!; slots[3] = null; }
      slots[0] = { item: defect === 'preview' ? 'oak_button' : spec.recipe, count: defect === 'preview-count' ? 1 : spec.output };
    }
    if (post && defect === 'other-output') slots[36] = { item: 'crafting_table', count: 1 };
    if (post && defect === 'over-consumed') slots[9]!.count--;
    if (post && defect === 'excess-output') slots[36]!.count++;
    if (post && defect === 'dirty') slots[1] = { item: 'oak_planks', count: 1 };
    if (defect === 'partial') slots.pop();
    if (defect === 'bad-count') slots[9]!.count = 2.5;
    const count = slots.slice(9).reduce((n, stack) => n + (stack?.count ?? 0), 0);
    const value = producer.sample(binding, { ...frame, source, revision, observedAt: post && defect === 'future' ? 999 : clock.now(),
      gap: post && defect === 'gap', freshness: post && defect === 'stale' ? 'stale' : 'current',
      context: post && defect === 'epoch' ? { ...bridge.context, bodyEpoch: 'foreign' } : bridge.context,
      lastCommandId: preview && defect === 'foreign-preview' ? 'another' : pre ? undefined : post && defect === 'wrong-command' ? 'other' : writes[0],
      inventoryEvidence: { evidence: 'complete', count: defect === 'total' ? count + 1 : count },
      craftInventory: defect === 'aggregate' ? undefined : { revision: post && defect === 'old-field' ? '11' : revision,
        workspace: defect === 'workbench' ? 'workbench' : 'inventory-2x2',
        recipes: defect === 'empty' ? [] : defect === 'unavailable' || (preview && defect === 'removed') ? ['oak_planks'] : ['stick','crafting_table','oak_planks','birch_planks'],
        windowId: defect === 'container' ? 1 : 0,
        windowGeneration: (preview && defect === 'reopened-preview' || post && defect === 'reopened-after') ? '8' : '7',
        cursor: preview && defect === 'resync' ? { item: 'oak_log', count: 1 } : defect === 'cursor' ? { item: 'stone', count: 1 } : null,
        slots, origin: defect === 'prediction' || (post && defect === 'predicted-after') ? 'prediction' : 'observed' },
    });
    if (defect === 'alias') slots[9]!.count = 1;
    return defect === 'copy' || (read && (pre && defect === 'bad-read' || preview && defect === 'copied-preview' || post && defect === 'copied-after')) ? { ...value } : value;
  }
  const runtime = createRuntime({ bridge, clock, bodyAdapter: body, db });
  open.push(runtime);
  const run = (id = 'one', recipe: string = spec.recipe) => runtime.router.invoke({ id, name: 'start_skill', arguments: JSON.stringify({ skill: 'craft_inventory', target: recipe }) });
  return { runtime, run, writes, takes, clock, release };
}

it.each(cases)('$recipe: one lifecycle and one audited composite effect', async spec => {
  const { runtime, run, writes, takes } = fixture('', spec);
  expect(runtime.router.availableSkills()).toContain('craft_inventory');
  expect(await run()).toMatchObject({ ok: true });
  expect(takes).toEqual([spec.recipe]);
  expect(writes).toHaveLength(1);
  expect(runtime.lifecycle.list()).toMatchObject([{ state: 'succeeded' }]);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'confirmed', intent: { kind: 'craft', recipe: { target: spec.recipe, ingredient: spec.input } },
    evidence: { commandId: writes[0], baseline: { revision: '10' }, preview: { revision: '11' }, observation: { revision: '12' } } }]);
  expect((await run()).ok).toBe(false);
  expect(writes).toHaveLength(1);
});

it.each(['missing','disabled','workbench','container','cursor','synthetic','copy','prediction','aggregate','partial','total','bad-count'])('%s: no tool exposure or dispatch', async defect => {
  const { runtime, run, writes } = fixture(defect);
  expect(runtime.router.availableSkills()).not.toContain('craft_inventory');
  expect(await run()).toMatchObject({ ok: false, error: 'capability-unavailable' });
  expect(runtime.store.listEffects()).toHaveLength(0);
  expect(writes).toEqual([]);
});
it.each(['bad-read','skip'])('%s: never crosses barrier', async defect => {
  const { runtime, run, writes } = fixture(defect);
  expect((await run()).ok).toBe(false);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'prepared' }]);
  expect(writes).toEqual([]);
});
it.each(['preview','removed','horizontal','preview-count','foreign-preview','reopened-preview','copied-preview','repeat','swallowed-repeat','receipt-only','double-take'])('%s: no authorization to take', async defect => {
  const { runtime, run, writes, takes } = fixture(defect);
  expect((await run()).ok).toBe(false);
  expect(writes).toHaveLength(1);
  expect(takes).toEqual([]);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous' }]);
});
it.each(['skip-preview','copied-after','wrong-command','old','time','old-field','epoch','rebind','gap','stale','future',
  'predicted-after','reopened-after','foreign','under-consumed','over-consumed','other-output','excess-output','no-output','dirty','old-read'])('%s: no confirmation after possible input', async defect => {
  const { runtime, run, writes } = fixture(defect);
  expect((await run()).ok).toBe(false);
  expect(writes).toHaveLength(1);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous', evidence: { commandId: writes[0] } }]);
  expect(runtime.lifecycle.list()[0]?.state).not.toBe('succeeded');
});
it('does not accept any other recipe', async () => {
  const { run, writes } = fixture();
  expect(await run('other', 'oak_button')).toMatchObject({ ok: false, error: 'invalid-tool-arguments' });
  expect(writes).toEqual([]);
});
it('inventory stacks are copied at the producer boundary', async () => {
  expect((await fixture('alias').run()).ok).toBe(true);
});
it.each(['timeout','cancel','recovery'])('%s: late continuation cannot authorize a take or retry', async mode => {
  const { runtime, run, clock, writes, takes, release } = fixture('hold');
  const result = run();
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  if (mode === 'timeout') clock.advance(1100);
  else if (mode === 'cancel') runtime.cancelOwnedExecutions();
  else {
    const row = runtime.store.listEffects()[0]!;
    expect(runtime.store.transitionEffect(row.effectId, 'ambiguous', { recovery: true }, { expectedRevision: row.revision, actor: 'recovery' }).status).toBe('applied');
    release();
  }
  expect((await result).ok).toBe(false);
  release(); await new Promise(resolve => setImmediate(resolve));
  expect(takes).toEqual([]);
  expect((await run()).ok).toBe(false);
  expect(writes).toHaveLength(1);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous' }]);
});

it('does not replay a consumed tool call after SQLite reopen or a recipe substitution', async () => {
  const db = join(mkdtempSync(join(tmpdir(), 'craft-ledger-')), 'runtime.db');
  const first = fixture('', cases[1], db);
  expect((await first.run()).ok).toBe(true);
  open.pop()!.close();
  const next = fixture('', cases[2], db);
  expect((await next.run()).ok).toBe(false);
  expect(next.writes).toEqual([]);
  expect(next.runtime.store.listEffects()).toMatchObject([{ status: 'confirmed', intent: { recipe: { target: 'stick' } } }]);
  expect((await next.run('different')).ok).toBe(true);
  expect(next.takes).toEqual(['crafting_table']);
});

// Regression from the isolated post-furnace failure: returning to window 0 did
// not establish an empty cursor. A later full sync precludes taking any planks.
it('post-close cursor resync during planks stops the command without replay', async () => {
  const { runtime, run, writes, takes } = fixture('resync', cases[0]);
  expect((await run()).ok).toBe(false);
  expect((await run()).ok).toBe(false);
  expect(writes).toHaveLength(1);
  expect(takes).toEqual([]);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous' }]);
});

it('uses existing split stock across a main slot and hotbar, with no gather step', async () => {
  const { run, takes } = fixture('relocated');
  expect((await run()).ok).toBe(true);
  expect(takes).toEqual(['stick']);
});
it.each([['short','craft-materials-missing'],['unavailable','recipe-unavailable'],['multiple','craft-ingredient-ambiguous']])('%s: returns actionable resolution without input', async (defect, error) => {
  const { runtime, run, writes } = fixture(defect);
  expect(await run()).toMatchObject({ ok: false, error, result: { target: 'stick', candidates: expect.any(Array) } });
  expect(runtime.store.listEffects()).toHaveLength(0);
  expect(writes).toEqual([]);
});
it('honors the chosen ingredient rather than selecting another wood', async () => {
  const { runtime, takes } = fixture('multiple');
  const invoke = (ingredient: string) => runtime.router.invoke({ id: ingredient, name: 'start_skill', arguments: JSON.stringify({ skill: 'craft_inventory', target: 'stick', ingredient }) });
  expect(await invoke('spruce_planks')).toMatchObject({ ok: false, error: 'craft-materials-missing' });
  expect((await invoke('oak_planks')).ok).toBe(true);
  expect(takes).toEqual(['stick']);
});
it('an explicit stock target already met does not trigger a redundant craft', async () => {
  const { runtime, writes } = fixture();
  const result = await runtime.router.invoke({ id: 'met', name: 'start_skill', arguments: JSON.stringify({ skill: 'craft_inventory', target: 'stick', minimum: 1 }) });
  expect(result).toMatchObject({ ok: false, error: 'stock-already-sufficient', result: { owned: 1 } });
  expect(writes).toEqual([]);
  expect(runtime.store.listEffects()).toHaveLength(0);
});

it.each(['empty','unavailable','multiple'])('discovery reflects only supported outputs in the current workspace: %s', async defect => {
  const { runtime } = fixture(defect);
  const discovery = await runtime.router.invoke({ id: 'list', name: 'find_skills', arguments: JSON.stringify({ query: 'craft_inventory' }) });
  const allowed = defect === 'unavailable' ? ['oak_planks'] : ['stick','crafting_table','oak_planks','birch_planks'];
  if (defect === 'empty') expect(discovery.result).toEqual([]);
  else expect(discovery.result).toMatchObject([{ parameters: { properties: { target: { enum: allowed } } } }]);
});
