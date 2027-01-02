import { expect, it } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { Legacy2DBodyAdapter } from '../../src/fixtures/body-adapter.js';
import { attachBodyAdapter } from '../../src/motor/contracts.js';
import { observeUi } from '../../src/skills/skills.js';

const context = (bridge: FakeClientBridge) => ({ bridge, report() {},
  lease: { leaseId: 'fixture', owner: 'fixture', resources: [], generation: 1, until: 1, contextEpoch: '' } });

it('does not confirm the candidate-shaped constant gameplay fallback through start_skill', async () => {
  const bridge = new FakeClientBridge(12, { context: { accountId: 'fixture' } });
  const snapshot = bridge.snapshot.bind(bridge);
  // Mirror only the candidate snapshot contract. No candidate connection or desktop.
  bridge.snapshot = (gap = false) => ({ ...snapshot(gap), cells: {}, fields: {}, source: 'observed-server', ui: 'gameplay' });
  const runtime = createRuntime({ db: ':memory:', profile: 'simulated', bridge });
  try {
    await runtime.start();
    for (const mode of ['chat', 'inventory'] as const) {
      bridge.setUi(mode);
      const result = await runtime.router.invoke({ id: mode, name: 'start_skill', arguments: JSON.stringify({ skill: 'observe_ui', proposalId: mode }) });
      expect.soft(result.ok).toBe(false);
      const execution = runtime.control.executions().find(row => row.proposalId === mode);
      expect.soft(execution).toMatchObject({ skillId: 'observe_ui', status: 'failed', reason: 'ui-observation-unavailable' });
      expect.soft(execution?.outcome).not.toBe('confirmed');
      expect.soft(JSON.stringify(result)).not.toContain('gameplay');
      expect(bridge.ui).toBe(mode);
    }
    // Restore the local bridge's field evidence for the independent read control.
    bridge.snapshot = snapshot;
    expect((await runtime.router.invoke({ id: 'read', name: 'get_inventory', arguments: '{}' })).ok).toBe(true);
    expect(await runtime.control.command({ requestId: 'finish', command: 'stop', payload: {} })).toMatchObject({ state: 'accepted', result: { stopping: true } });
  } finally { await runtime.close(); }
});

it('retains distinct simulated UI modes and honors cancellation', () => {
  const bridge = new FakeClientBridge();
  for (const ui of ['gameplay','chat','inventory'] as const) {
    bridge.setUi(ui);
    expect(observeUi(context(bridge))).toMatchObject({ ok: true, outcome: 'confirmed', value: { ui, source: 'simulated' } });
  }
  expect(observeUi({ ...context(bridge), isCanceled: () => true })).toEqual({ ok: false, outcome: 'canceled' });
});

it('never confirms missing, stale, unavailable, predicted or gapped UI observations', () => {
  const bridge = new FakeClientBridge();
  const snapshot = bridge.snapshot();
  const ui = snapshot.fields.ui!;
  for (const frame of [
    { ...snapshot, fields: {} }, { ...snapshot, gap: true }, { ...snapshot, freshness: 'stale' as const },
    { ...snapshot, context: { ...snapshot.context, bodyEpoch: 'other' } },
    { ...snapshot, source: 'observed-server' as const, fields: { ui: { ...ui, source: 'observed-server' as const } } },
    { ...snapshot, fields: { ui: { ...ui, available: false } } },
    { ...snapshot, fields: { ui: { ...ui, freshness: 'unknown' as const } } },
    { ...snapshot, fields: { ui: { ...ui, source: 'predicted' as const } } },
  ]) {
    bridge.snapshot = () => frame;
    expect(observeUi(context(bridge))).toEqual({ ok: false, outcome: 'failed', reason: 'ui-observation-unavailable' });
  }
});

it.each(['observed-server', 'synthetic', 'simulated', 'legacy-simulated'] as const)('checks the attached %s source even with a simulated bridge', source => {
  const bridge = new FakeClientBridge();
  const adapter = new Legacy2DBodyAdapter(bridge);
  Object.defineProperty(adapter, 'source', { value: source });
  attachBodyAdapter(bridge, adapter);
  const result = observeUi(context(bridge));
  if (source === 'simulated' || source === 'legacy-simulated') expect(result.outcome).toBe('confirmed');
  else expect(result).toEqual({ ok: false, outcome: 'failed', reason: 'ui-observation-unavailable' });
});

it('requires a finite field interval containing the local simulation sequence', () => {
  const bridge = new FakeClientBridge();
  bridge.walk(1, 0);
  const snapshot = bridge.snapshot();
  expect(snapshot.revision).toBe('1');
  expect(observeUi(context(bridge)).outcome).toBe('confirmed');
  for (const [observedAt, expiresAt] of [[1,1], [0,1], [2,3], [0,Infinity], [NaN,2], [1,undefined]] as const) {
    bridge.snapshot = () => ({ ...snapshot, fields: { ui: { ...snapshot.fields.ui!, observedAt, expiresAt } } });
    expect(observeUi(context(bridge))).toEqual({ ok: false, outcome: 'failed', reason: 'ui-observation-unavailable' });
  }
});
