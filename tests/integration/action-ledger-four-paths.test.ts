import { afterEach, expect, it, vi } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { ManualClock } from '../../src/contracts/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { createSimulatedBodyAdapter } from '../../src/fixtures/body-adapter.js';
import type { BodyAdapter, DigOptions, WorldObservation } from '../../src/motor/contracts.js';
import { registerObservationProducer } from '../../src/motor/observation-authority.js';

const pos = { x: 1, y: 0, z: 0 };
const requests = {
  place: { skill: 'place_block', ...pos, block: 'stone' },
  interact: { skill: 'interact', ...pos }, attack: { skill: 'attack', entityId: 7 },
  dig: { skill: 'gather_blocks', block: 'stone' },
};
type Kind = keyof typeof requests;
const open: ReturnType<typeof createRuntime>[] = [];
afterEach(() => { while (open.length) open.pop()!.close(); });

// An explicitly registered in-process producer: even negative successor cases
// have a genuine producer stamp. Only the specified evidence varies.
function fixture(kind: Kind, defect = '') {
  const bridge = new FakeClientBridge();
  const clock = new ManualClock();
  const base = createSimulatedBodyAdapter(bridge.context, clock);
  const frame = base.peek!();
  let commandId: string | undefined;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const dispatch = async (options: DigOptions) => {
    if (defect === 'skipped') return;
    options.beforeDispatch!();
    commandId = options.commandId;
    if (defect === 'hold') await gate;
    if (defect !== 'time') clock.advance(1);
    if (defect === 'binding') producer.bind({});
  };
  const body: BodyAdapter = {
    context: bridge.context, clock, source: 'simulated', capabilities: base.capabilities,
    submit: base.submit.bind(base), release: base.release.bind(base),
    observe: async () => {
      const value = sample();
      return (commandId ? defect === 'copy' : defect === 'untrusted') ? { ...value } : value;
    },
    peek: () => sample(), findBlock: async () => pos,
    place: async (_pos, _block, options) => dispatch(options),
    interact: async (_pos, options) => dispatch(options),
    attack: async (_id, options) => dispatch(options),
    digBlock: async (_pos, _block, options) => {
      await dispatch(options!);
      return { accepted: true, collected: 1, items: ['stone'], commandId: defect === 'receipt' ? 'other' : commandId };
    },
  };
  if (defect === 'missing') delete body[kind === 'dig' ? 'digBlock' : kind];
  const producer = registerObservationProducer(body, clock, 'simulated');
  const binding = producer.bind(body);
  function sample(): WorldObservation {
    const post = Boolean(commandId);
    const changed = post && defect !== 'unchanged';
    const revision = post ? '11' : '10';
    const cells = new Map(frame.cells);
    const blocked = kind === 'dig' ? !changed : kind === 'place' ? changed : true;
    cells.set('1,0,0', { pos, cell: blocked ? 'blocked' : 'free', shape: blocked ? 'full_cube' : 'air',
      block: blocked ? (post && defect === 'target' ? 'dirt' : 'stone') : undefined, revision: defect === 'field' ? '10' : revision });
    const fieldRevision = defect === 'field' ? '10' : revision;
    return producer.sample(binding, { ...frame, cells, revision: defect === 'revision' ? '10' : revision,
      context: post && defect === 'epoch' ? { ...bridge.context, bodyEpoch: 'old' } : post && defect === 'scope' ? { ...bridge.context, accountId: 'other' } : bridge.context,
      worldRevision: revision, observedAt: clock.now(), gap: post && defect === 'gap',
      freshness: post && defect === 'unknown' ? 'unknown' : post && defect === 'stale' ? 'stale' : 'current',
      lastCommandId: defect === 'command' ? 'other' : commandId,
      inventoryEvidence: { evidence: 'complete', count: changed && defect !== 'inventory' ? 2 : 1 },
      window: changed ? { open: true, pos: defect === 'target' ? { ...pos, z: 1 } : pos, revision: fieldRevision } : { open: false, revision },
      entity: { entityId: post && defect === 'target' ? 8 : 7, hitSequence: changed ? '6' : '5', revision: fieldRevision },
    });
  }
  const runtime = createRuntime({ bridge, clock, bodyAdapter: body });
  open.push(runtime);
  const run = () => runtime.router.invoke({ id: 'test', name: 'start_skill', arguments: JSON.stringify(requests[kind]) });
  return { runtime, run, clock, release, command: () => commandId };
}

for (const kind of ['place', 'interact', 'attack', 'dig'] as const) {
  it(`${kind}: dispatch baseline survives trusted successor settlement`, async () => {
    const { runtime, run, command } = fixture(kind);
    expect(await run()).toMatchObject({ ok: true });
    expect(command()).toBeTruthy();
    expect(runtime.lifecycle.list()).toMatchObject([{ state: 'succeeded' }]);
    expect(runtime.store.listEffects()).toMatchObject([{ intent: { kind }, status: 'confirmed', evidence: {
      commandId: command(), baseline: { revision: '10' }, observation: { revision: '11' },
    } }]);
  });
  it(`${kind}: absent capability is not advertised or dispatched`, async () => {
    const { runtime, run } = fixture(kind, 'missing');
    expect(runtime.router.availableSkills()).not.toContain(requests[kind].skill);
    expect(await run()).toMatchObject({ ok: false, error: 'capability-unavailable' });
    expect(runtime.store.listEffects()).toHaveLength(0);
  });
  it(`${kind}: a resolved call without beforeDispatch cannot cross the barrier`, async () => {
    const { runtime, run } = fixture(kind, 'skipped');
    expect((await run()).ok).toBe(false);
    expect(runtime.store.listEffects().map(effect => effect.status)).toEqual(kind === 'dig' ? [] : ['prepared']);
  });
  it(`${kind}: an unstamped baseline prevents the first input`, async () => {
    const { runtime, run, command } = fixture(kind, 'untrusted');
    expect((await run()).ok).toBe(false);
    expect(command()).toBeUndefined();
    expect(runtime.store.listEffects().every(row => row.status === 'prepared')).toBe(true);
  });
  it.each(['copy', 'command', 'gap', 'epoch', 'unknown', 'stale', 'scope', 'binding', 'time', 'field', 'revision', 'unchanged',
    ...(kind === 'dig' ? ['inventory', 'receipt'] : ['target'])])(`${kind}: rejects %s`, async defect => {
    const { runtime, run } = fixture(kind, defect);
    expect((await run()).ok).toBe(false);
    expect(runtime.store.listEffects()).toMatchObject([{ status: expect.stringMatching(/^(ambiguous|partial)$/) }]);
    expect(runtime.lifecycle.list()[0]?.state).not.toBe('succeeded');
  });
}

it.each(['cancel', 'timeout', 'CAS'])('late completion after %s cannot overwrite the ledger', async mode => {
  const { runtime, run, release, clock } = fixture('attack', 'hold');
  const pending = run();
  await vi.waitFor(() => expect(runtime.store.listEffects()[0]?.status).toBe('may-have-dispatched'));
  const effect = runtime.store.listEffects()[0]!;
  expect(effect.evidence).toMatchObject({ baseline: { revision: '10' } });
  if (mode === 'cancel') runtime.cancelOwnedExecutions();
  else if (mode === 'timeout') clock.advance(1_100);
  else {
    expect(runtime.store.transitionEffect(effect.effectId, 'ambiguous', { recovery: true }, { expectedRevision: effect.revision, actor: 'recovery' }).status).toBe('applied');
    release();
  }
  expect((await pending).ok).toBe(false);
  release();
  await new Promise(resolve => setImmediate(resolve));
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous', ...(mode === 'CAS' ? { evidence: { recovery: true } } : {}) }]);
});

it('never re-reads a failed bridge while draining a dispatched write', async () => {
  const bridge = new FakeClientBridge();
  const runtime = createRuntime({ bridge });
  open.push(runtime);
  const place = bridge.place.bind(bridge);
  vi.spyOn(bridge, 'place').mockImplementation((...args) => {
    const receipt = place(...args);
    bridge.configureFault('snapshot', { fault: 'failure' });
    return receipt;
  });
  expect((await runtime.router.invoke({ id: 'p', name: 'start_skill', arguments: JSON.stringify({ skill: 'place_one', x: 1, y: 0 }) })).ok).toBe(false);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous', evidence: { commandId: expect.any(String), baseline: { revision: '0' } } }]);
});

it('a wrong legacy receipt cannot authorize another dig or erase the dispatch command', async () => {
  const bridge = new FakeClientBridge();
  bridge.block(1, 0); bridge.block(0, 1);
  const runtime = createRuntime({ bridge });
  open.push(runtime);
  const dig = bridge.digBlock.bind(bridge);
  const spy = vi.spyOn(bridge, 'digBlock').mockImplementation((...args) => ({ ...dig(...args), commandId: 'other' }));
  expect((await runtime.router.invoke({ id: 'g', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', count: 2, block: 'stone' }) })).ok).toBe(false);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous', evidence: { commandId: spy.mock.calls[0]![3] } }]);
});
