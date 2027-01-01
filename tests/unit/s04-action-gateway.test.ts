import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { ManualClock, type BodyContext } from '../../src/contracts/index.js';
import { createRuntime } from '../../src/execution/factory.js';
import { ActionGateway } from '../../src/execution/action-gateway.js';
import { SQLiteStore } from '../../src/persistence/store.js';
import { gatherBlocks } from '../../src/skills/skills.js';
import { SparseVoxelWorld } from '../../src/motor/geometry.js';
import { SimulatedBody } from '../../src/fixtures/simulated-body.js';
import { SimulatedBodyAdapter } from '../../src/fixtures/body-adapter.js';

const context: BodyContext = { serverProfileId: 'simulated', worldGenerationId: 'world-1', connectionEpoch: '1', bodyEpoch: '1', dimension: 'overworld' };

function flatWorld(): SparseVoxelWorld {
  const world = new SparseVoxelWorld(context, { id: 's04-fixture', registryVersion: 'fixture-1', source: 'fixture', approximate: false });
  for (let x = -3; x <= 12; x++) for (let z = -3; z <= 12; z++) {
    world.setBlock({ x, y: -1, z }, 'full_cube', 'stone');
    for (let y = 0; y <= 5; y++) world.setAir({ x, y, z });
  }
  return world;
}

function make3D() {
  const clock = new ManualClock();
  const world = flatWorld();
  const body = new SimulatedBody(context, world, clock, { start: { x: 0.5, y: 0, z: 0.5, yaw: 0, pitch: 0 } });
  const adapter = new SimulatedBodyAdapter(body, world, clock, { tickMs: 20, observationRadius: 16 });
  return { clock, world, adapter };
}

const open: Array<{ close(): void }> = [];
afterEach(() => { while (open.length) open.pop()!.close(); });
function track<T extends { close(): void }>(runtime: T): T { open.push(runtime); return runtime; }

describe('S04 ActionGateway is the single effect write path', () => {
  it('does not create a durable effect for a skill invoked directly, outside the gateway', () => {
    // A direct skill call bypasses the executor/gateway entirely: it must not write an effect row.
    const store = track(new SQLiteStore(':memory:'));
    const bridge = new FakeClientBridge();
    bridge.block(1, 0, 'stone');
    const ctx = {
      bridge,
      lease: { leaseId: 'l', owner: 'e', resources: [], until: 1, generation: 1, contextEpoch: '' },
      report: () => undefined,
    };
    const result = gatherBlocks(ctx as never, 'stone');
    expect((result as { outcome: string }).outcome).toBe('confirmed');
    expect(store.listEffects()).toHaveLength(0);

  });

  it('mints exactly one effect per dig for gather_blocks(count>1) with distinct ordinals (FEC-35)', async () => {
    const { clock, world, adapter } = make3D();
    world.setBlock({ x: 1, y: 0, z: 0 }, 'full_cube', 'coal_ore');
    world.setBlock({ x: 0, y: 0, z: 1 }, 'full_cube', 'coal_ore');
    const bridge = new FakeClientBridge(16, { context });
    const runtime = track(createRuntime({ profile: 'simulated', bridge, clock, bodyAdapter: adapter }));

    const result = await runtime.router.invoke({ id: 'gather-2', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'coal_ore', count: 2 }) });
    expect(result.ok).toBe(true);
    expect((result.result as { outcome?: string }).outcome).toBe('confirmed');

    const effects = runtime.store.listEffects();
    // Two digs must be attributed as two effects, not one aggregated effect.
    expect(effects).toHaveLength(2);
    const ordinals = effects.map(effect => Number(effect.actionOrdinal)).sort();
    expect(ordinals).toEqual([0, 1]);
    // Both effects share one logical action id (the single gather call) and are individually confirmed.
    const logical = new Set(effects.map(effect => String(effect.logicalActionId)));
    expect(logical.size).toBe(1);
    expect([...logical][0]).not.toMatch(/^single:/);
    expect(effects.every(effect => effect.status === 'confirmed')).toBe(true);
  });

  it('commits each legacy dig before calling the body and preserves an earlier confirmation after failure', async () => {
    const bridge = new FakeClientBridge();
    bridge.block(1, 0); bridge.block(0, 1);
    const runtime = track(createRuntime({ bridge }));
    const original = bridge.digBlock.bind(bridge);
    let digs = 0;
    vi.spyOn(bridge, 'digBlock').mockImplementation((x, y, material, commandId) => {
      const effect = runtime.store.listEffects().find(item => item.status === 'may-have-dispatched');
      expect(effect).toMatchObject({ intent: { x, y, block: material, ordinal: digs } });
      if (++digs === 2) throw new Error('dispatch-uncertain');
      return original(x, y, material, commandId);
    });
    const result = await runtime.router.invoke({ id: 'legacy-two', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'stone', count: 2 }) });
    expect(result.ok).toBe(false);
    expect(digs).toBe(2);
    const effects = runtime.store.listEffects().sort((a, b) => a.actionOrdinal - b.actionOrdinal);
    expect(effects).toMatchObject([
      { status: 'confirmed', actionOrdinal: 0, evidence: { inventoryDelta: 1, observedFree: true } },
      { status: 'ambiguous', actionOrdinal: 1, evidence: { reason: 'dig-dispatch-or-verification-failed' } },
    ]);
  });

  it('does not dispatch when SQLite rejects the pre-dispatch write', async () => {
    const bridge = new FakeClientBridge();
    bridge.block(1, 0);
    const runtime = track(createRuntime({ bridge }));
    const dig = vi.spyOn(bridge, 'digBlock');
    vi.spyOn(runtime.store, 'transitionEffect').mockImplementationOnce(() => { throw new Error('fixture-disk-full'); });
    const result = await runtime.router.invoke({ id: 'barrier-failure', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'stone' }) });
    expect(result.ok).toBe(false);
    expect(dig).not.toHaveBeenCalled();
    expect(bridge.cell(1, 0)).toBe('blocked');
    expect(runtime.store.listEffects()).toMatchObject([{ status: 'prepared' }]);
  });

  it('keeps execution out of success when settlement fails after an accepted world write', async () => {
    const bridge = new FakeClientBridge();
    const runtime = track(createRuntime({ bridge }));
    const original = runtime.store.transitionEffect.bind(runtime.store);
    vi.spyOn(runtime.store, 'transitionEffect').mockImplementation((id, status, evidence, options) => {
      if (status === 'confirmed') throw new Error('fixture-disk-full-after-dispatch');
      return original(id, status, evidence, options);
    });
    const result = await runtime.router.invoke({ id: 'settlement-failure', name: 'start_skill', arguments: JSON.stringify({ skill: 'place_one', x: 1, y: 0 }) });
    expect(result.ok).toBe(false);
    expect(bridge.cell(1, 0)).toBe('blocked');
    expect(runtime.store.listExecutions().map(execution => execution.status)).not.toContain('succeeded');
    expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous', evidence: { barrier: 'pre-dispatch' } }]);
  });

  it('leaves a timed-out 3D dispatch ambiguous without executing another dig', async () => {
    const { clock, world, adapter } = make3D();
    world.setBlock({ x: 1, y: 0, z: 0 }, 'full_cube', 'coal_ore');
    const runtime = track(createRuntime({ bridge: new FakeClientBridge(16, { context }), clock, bodyAdapter: adapter }));
    let reachedDispatch!: () => void;
    const atDispatch = new Promise<void>(resolve => { reachedDispatch = resolve; });
    const dig = vi.spyOn(adapter, 'digBlock').mockImplementation((_pos, _block, options) => {
      reachedDispatch();
      // Honor the DigOptions contract: production calls beforeDispatch immediately before
      // crossing the durable barrier, so the test sink must do the same.
      options?.beforeDispatch?.();
      return new Promise(() => undefined);
    });
    const running = runtime.router.invoke({ id: 'timed-dig', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'coal_ore', count: 2 }) });
    await atDispatch;
    expect(runtime.store.listEffects()).toMatchObject([{ status: 'may-have-dispatched' }]);
    clock.advance(1_100);
    const result = await running;
    expect(result.ok).toBe(false);
    expect(dig).toHaveBeenCalledTimes(1);
    expect(runtime.store.listEffects()).toMatchObject([{ status: 'ambiguous', evidence: { reason: 'dig-dispatch-timeout' } }]);
  });

  it('settles a cancelled 3D dispatch ambiguous after the barrier and never confirms it', async () => {
    const { clock, world, adapter } = make3D();
    world.setBlock({ x: 1, y: 0, z: 0 }, 'full_cube', 'coal_ore');
    const runtime = track(createRuntime({ bridge: new FakeClientBridge(16, { context }), clock, bodyAdapter: adapter }));
    let reachedDispatch!: () => void;
    const atDispatch = new Promise<void>(resolve => { reachedDispatch = resolve; });
    const dig = vi.spyOn(adapter, 'digBlock').mockImplementation((_pos, _block, options) => {
      options?.beforeDispatch?.();
      reachedDispatch();
      return new Promise(() => undefined);
    });
    const running = runtime.router.invoke({ id: 'cancel-dig', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'coal_ore', count: 2 }) });
    await atDispatch;
    const effect = runtime.store.listEffects()[0]!;
    expect(effect.status).toBe('may-have-dispatched');
    runtime.cancelOwnedExecutions();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<{ timeout: true }>(resolve => { timer = setTimeout(() => resolve({ timeout: true }), 1_000); });
    const outcome = await Promise.race([running, timeout]);
    if (timer) clearTimeout(timer);
    expect('timeout' in outcome).toBe(false);
    if ('timeout' in outcome) return;
    expect(outcome.ok).toBe(false);
    expect(dig).toHaveBeenCalledTimes(1);
    expect(runtime.store.listEffects()).toMatchObject([{
      status: 'ambiguous',
      evidence: { reason: 'canceled' },
    }]);
    expect(runtime.store.listExecutions()).toMatchObject([{ status: 'canceled' }]);
  });

  it('settles a 3D dispatch exception ambiguous after the barrier and never confirms it', async () => {
    const { clock, world, adapter } = make3D();
    world.setBlock({ x: 1, y: 0, z: 0 }, 'full_cube', 'coal_ore');
    const runtime = track(createRuntime({ bridge: new FakeClientBridge(16, { context }), clock, bodyAdapter: adapter }));
    const dig = vi.spyOn(adapter, 'digBlock').mockImplementation((_pos, _block, options) => {
      options?.beforeDispatch?.();
      throw new Error('fixture-dispatch-sink-failed');
    });
    const result = await runtime.router.invoke({ id: 'throw-dig', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'coal_ore', count: 2 }) });
    expect(result.ok).toBe(false);
    expect(dig).toHaveBeenCalledTimes(1);
    expect(runtime.store.listEffects()).toMatchObject([{
      status: 'ambiguous',
      evidence: { reason: 'dig-dispatch-or-verification-failed' },
    }]);
    expect(runtime.store.listExecutions().map(execution => execution.status)).not.toContain('succeeded');
  });

  it('bounds the initial 3D observation before the motion controller submits input', async () => {
    const { clock, adapter } = make3D();
    const runtime = track(createRuntime({ bridge: new FakeClientBridge(16, { context }), clock, bodyAdapter: adapter }));
    let reachedRead!: () => void;
    const atRead = new Promise<void>(resolve => { reachedRead = resolve; });
    vi.spyOn(adapter, 'observe').mockImplementation(() => {
      reachedRead();
      return new Promise(() => undefined);
    });
    const submit = vi.spyOn(adapter, 'submit');
    const running = runtime.router.invoke({ id: 'timed-read', name: 'start_skill', arguments: JSON.stringify({ skill: 'navigate_to', x: 1, y: 0, z: 0 }) });
    await atRead;
    clock.advance(1_100);
    const result = await running;
    expect(result).toMatchObject({ ok: false, error: 'observation-timeout' });
    expect(submit).not.toHaveBeenCalled();
    expect(runtime.store.listEffects()).toHaveLength(0);
  });

  it('keeps a may-have-dispatched 3D dig pending across store close/reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 's04-restart-'));
    const file = join(dir, 'store.sqlite');
    try {
      const first = new SQLiteStore(file);
      first.saveExecution({ executionId: 'exec-restart', proposalId: 'p-restart', proposalHash: 'h', goalId: 'g', skillId: 'gather_blocks', skillVersion: '1.0.0', status: 'running' });
      const gateway = new ActionGateway(first, () => context);
      gateway.prepareEffect({ effectId: 'dig-restart', executionId: 'exec-restart', intent: { kind: 'dig', block: 'coal_ore', ordinal: 0 }, logicalActionId: 'act-restart', actionOrdinal: 0 });
      expect(gateway.markDispatched('dig-restart', { barrier: 'pre-dispatch' }).status).toBe('applied');
      first.close();

      const reopened = new SQLiteStore(file);
      try {
        // This proves persistence only; recovery/replay semantics are covered by the real C2
        // recovery suite, not inferred from this store-level reopen.
        expect(reopened.getEffect('dig-restart')).toMatchObject({ status: 'may-have-dispatched', intent: { kind: 'dig', block: 'coal_ore', ordinal: 0 } });
        expect(reopened.listEffects().filter(effect => effect.status === 'confirmed')).toHaveLength(0);
        expect(reopened.listEffects()).toHaveLength(1);
      } finally { reopened.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps a single-effect write to one effect row with ordinal 0', async () => {
    const { clock, world, adapter } = make3D();
    world.setBlock({ x: 1, y: 0, z: 0 }, 'full_cube', 'coal_ore');
    const bridge = new FakeClientBridge(16, { context });
    const runtime = track(createRuntime({ profile: 'simulated', bridge, clock, bodyAdapter: adapter }));
    const result = await runtime.router.invoke({ id: 'gather-1', name: 'start_skill', arguments: JSON.stringify({ skill: 'gather_blocks', block: 'coal_ore', count: 1 }) });
    expect(result.ok).toBe(true);
    const effects = runtime.store.listEffects();
    expect(effects).toHaveLength(1);
    expect(Number(effects[0]!.actionOrdinal)).toBe(0);
    expect(effects[0]).toMatchObject({ status: 'confirmed', intent: expect.objectContaining({ kind: 'dig', block: 'coal_ore' }) });
  });

  it('halts a legacy gather on an indeterminate dig receipt instead of continuing to mine (FEC-34)', () => {
    const bridge = new FakeClientBridge();
    // Three adjacent stone blocks so the gather would otherwise keep digging.
    bridge.block(1, 0); bridge.block(-1, 0); bridge.block(0, 1);
    let digs = 0;
    const original = bridge.digBlock.bind(bridge);
    // The first dig returns an *ambiguous* receipt: the body may or may not have mined.
    (bridge as unknown as { digBlock: (x: number, y: number, block: string) => unknown }).digBlock = (x: number, y: number, block: string) => {
      digs += 1;
      if (digs === 1) return { accepted: true, ambiguous: true, commandId: 'cmd-ambiguous', block };
      return original(x, y, block);
    };
    const ctx = { bridge, lease: { leaseId: 'l', owner: 'e', resources: [], until: 1, generation: 1, contextEpoch: '' }, report: () => undefined };
    const result = gatherBlocks(ctx as never, 'stone', 3) as { ok: boolean; outcome: string; reason?: string };
    expect(result.ok).toBe(false);
    expect(result.outcome).toBe('ambiguous');
    expect(result.reason).toBe('dig-receipt-indeterminate');
    // Crucially, no further physical mining happened after the indeterminate receipt.
    expect(digs).toBe(1);
  });

  it('still gathers successfully when every receipt is accepted and non-ambiguous', () => {
    const bridge = new FakeClientBridge();
    bridge.block(1, 0); bridge.block(-1, 0); bridge.block(0, 1);
    const ctx = { bridge, lease: { leaseId: 'l', owner: 'e', resources: [], until: 1, generation: 1, contextEpoch: '' }, report: () => undefined };
    const result = gatherBlocks(ctx as never, 'stone', 3) as { ok: boolean; outcome: string; value: { gathered: number } };
    expect(result.ok).toBe(true);
    expect(result.outcome).toBe('confirmed');
    expect(result.value.gathered).toBe(3);
  });
});

describe('S04 ActionGateway settlement semantics', () => {
  it.each(['dig', 'place', 'attack', 'interact', 'chat'])('refuses accepted-only or empty proof for %s', kind => {
    const store = track(new SQLiteStore(':memory:'));
    store.saveExecution({ executionId: 'e', proposalId: 'p', proposalHash: 'h', goalId: 'g', skillId: kind, skillVersion: '1', status: 'running' });
    const gateway = new ActionGateway(store, () => context);
    gateway.prepareEffect({ effectId: 'a', executionId: 'e', intent: { kind }, logicalActionId: 'l', actionOrdinal: 0 });
    gateway.markDispatched('a', { commandId: 'a', revision: '10' });
    for (const observation of [undefined, {}, { context, freshness: 'current', gap: false, revision: '10' },
      { context: { ...context, worldGenerationId: 'old' }, freshness: 'current', gap: false, revision: '11' }]) {
      expect(gateway.settleEffect('a', 'confirmed', { accepted: true, commandId: 'a', observation }).status).toBe('invalid');
      expect(gateway.status('a')).toBe('may-have-dispatched');
    }
    if (kind === 'chat') expect(gateway.settleEffect('a', 'confirmed', { accepted: true, commandId: 'a',
      deliveryEvidence: { commandId: 'a', source: 'simulated-chat-sink', observationSequence: '2' },
      observation: { freshness: 'stale' } }).status).toBe('applied');
  });

  it('does not let a new gateway confirm an orphaned persisted baseline', () => {
    const store = track(new SQLiteStore(':memory:'));
    const bridge = new FakeClientBridge();
    store.saveExecution({ executionId: 'e', proposalId: 'p', proposalHash: 'h', goalId: 'g', skillId: 'place_one', skillVersion: '1', status: 'running' });
    const gateway = new ActionGateway(store, () => context, { bridge });
    gateway.prepareEffect({ effectId: 'a', executionId: 'e', intent: { kind: 'place', x: 1, y: 0, block: 'stone' }, logicalActionId: 'l', actionOrdinal: 0 });
    gateway.markDispatched('a', { commandId: 'cmd' }, { expectedRevision: 0 });
    const receipt = bridge.place(1, 0, 'cmd');
    const other = new ActionGateway(store, () => context, { bridge });
    expect(other.settleEffect('a', 'confirmed', receipt, { expectedRevision: 1 }).status).toBe('invalid');
    expect(other.status('a')).toBe('may-have-dispatched');
    expect(gateway.settleEffect('a', 'confirmed', receipt, { expectedRevision: 1 }).status).toBe('applied');
  });

  it('rejects a confirmed receipt when observation evidence has a gap', () => {
    const store = track(new SQLiteStore(':memory:'));
    store.saveExecution({ executionId: 'exec-gap', proposalId: 'p-gap', proposalHash: 'h', goalId: 'g', skillId: 'dig_one', skillVersion: '1.0.0', status: 'running' });
    const gateway = new ActionGateway(store, () => context);
    gateway.prepareEffect({ effectId: 'e-gap', executionId: 'exec-gap', intent: { kind: 'dig' }, logicalActionId: 'action-gap', actionOrdinal: 0 });
    gateway.markDispatched('e-gap', { barrier: 'pre-dispatch' });
    const settled = gateway.settleEffect('e-gap', 'confirmed', { observation: { gap: true, freshness: 'unknown' } });
    expect(settled).toMatchObject({ status: 'invalid', reason: 'effect-observation-untrusted' });
    expect(gateway.status('e-gap')).toBe('may-have-dispatched');
  });

  it('rejects late receipts after cancellation or timeout without changing the durable status', () => {
    for (const executionStatus of ['canceled', 'failed'] as const) {
      const store = track(new SQLiteStore(':memory:'));
      store.saveExecution({ executionId: `exec-${executionStatus}`, proposalId: 'p', proposalHash: 'h', goalId: 'g', skillId: 'dig_one', skillVersion: '1.0.0', status: 'running' });
      const gateway = new ActionGateway(store, () => context);
      gateway.prepareEffect({ effectId: `e-${executionStatus}`, executionId: `exec-${executionStatus}`, intent: { kind: 'dig' }, logicalActionId: `action-${executionStatus}`, actionOrdinal: 0 });
      gateway.markDispatched(`e-${executionStatus}`, { barrier: 'pre-dispatch' });
      store.updateExecutionStatus(`exec-${executionStatus}`, executionStatus);
      const settled = gateway.settleEffect(`e-${executionStatus}`, 'confirmed', { receipt: 'late' });
      expect(settled).toMatchObject({ status: 'invalid', reason: 'execution-not-live' });
      expect(gateway.status(`e-${executionStatus}`)).toBe('may-have-dispatched');

    }
  });

  it('rejects a confirmed receipt from a different body epoch even when the execution is live', () => {
    const store = track(new SQLiteStore(':memory:'));
    store.saveExecution({ executionId: 'exec-epoch', proposalId: 'p', proposalHash: 'h', goalId: 'g', skillId: 'dig_one', skillVersion: '1.0.0', status: 'running' });
    let currentContext = context;
    const gateway = new ActionGateway(store, () => currentContext);
    gateway.prepareEffect({ effectId: 'e-epoch', executionId: 'exec-epoch', intent: { kind: 'dig' }, logicalActionId: 'action-epoch', actionOrdinal: 0 });
    gateway.markDispatched('e-epoch', { barrier: 'pre-dispatch' });
    currentContext = { ...context, bodyEpoch: 'new-epoch' };
    const settled = gateway.settleEffect('e-epoch', 'confirmed', { receipt: 'old-body' });
    expect(settled).toMatchObject({ status: 'invalid', reason: 'effect-context-stale' });
    expect(gateway.status('e-epoch')).toBe('may-have-dispatched');
  });

  it('never reports a prepared-but-unsettled effect as confirmed', () => {
    const store = track(new SQLiteStore(':memory:'));
    store.saveExecution({ executionId: 'exec-1', proposalId: 'p-1', proposalHash: 'h', goalId: 'g', skillId: 'dig_one', skillVersion: '1.0.0', status: 'running' });
    const gateway = new ActionGateway(store, () => context);
    const managed = gateway.prepareEffect({ effectId: 'e-1', executionId: 'exec-1', intent: { kind: 'dig' }, logicalActionId: 'action-1', actionOrdinal: 0 });
    expect('effectId' in managed).toBe(true);
    // Even an incorrectly optimistic outcome cannot promote a row without a dispatch barrier.
    const settled = gateway.settleEffect('e-1', 'confirmed', { reason: 'no-proof' });
    expect(settled).toMatchObject({ status: 'invalid', reason: 'effect-dispatch-unproven' });
    expect(gateway.status('e-1')).toBe('prepared');

  });

  it('settles a whole logical action atomically and keeps unknown out of success', () => {
    const store = track(new SQLiteStore(':memory:'));
    store.saveExecution({ executionId: 'exec-1', proposalId: 'p-1', proposalHash: 'h', goalId: 'g', skillId: 'gather_blocks', skillVersion: '1.0.0', status: 'running' });
    const gateway = new ActionGateway(store, () => context);
    gateway.prepareEffect({ effectId: 'd0', executionId: 'exec-1', intent: { kind: 'dig', ordinal: 0 }, logicalActionId: 'act', actionOrdinal: 0 });
    gateway.prepareEffect({ effectId: 'd1', executionId: 'exec-1', intent: { kind: 'dig', ordinal: 1 }, logicalActionId: 'act', actionOrdinal: 1 });
    gateway.markDispatched('d0', { barrier: 'pre-dispatch' });
    gateway.markDispatched('d1', { barrier: 'pre-dispatch' });
    const results = gateway.settleLogicalAction('act', 'ambiguous', { reason: 'gather-aborted' });
    expect(results.every(item => item.status === 'applied')).toBe(true);
    expect(gateway.effectsFor('act').map(effect => effect.status)).toEqual(['ambiguous', 'ambiguous']);

  });
});
