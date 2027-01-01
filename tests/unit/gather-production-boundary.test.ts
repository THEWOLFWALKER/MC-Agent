import { describe, expect, it, vi } from 'vitest';
import { AdapterRegistry } from '../../src/compat/registry.js';
import { registerTargetLifecycleCandidate } from '../../src/compat/target-lifecycle.js';
import type { ProtocolFrame } from '../../src/compat/ports.js';
import { ProtocolBodyProjection } from '../../src/bridge/protocol/body-projection.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { ManualClock, type BodyContext } from '../../src/contracts/index.js';
import { attachBodyAdapter, currentBodyObservation, type BodyAdapter, type ObservedCell, type WorldObservation } from '../../src/motor/contracts.js';
import { observationBinding, registerObservationProducer } from '../../src/motor/observation-authority.js';
import { runGatherExperiment } from '../../src/motor/experimental-gather.js';
import { missingSkillCapability } from '../../src/execution/admission.js';
import { gatherBody } from '../../src/skills/navigation.js';

// Offline boundary tests for the production gather skill chain. They assert only that an
// UNAUTHORIZED observation can never become a confirmed harvest. They are NOT evidence that a
// real server harvest succeeded: that must be proved by independent before/after server-side
// evidence, never by this suite.

const baseContext = (over: Partial<BodyContext> = {}): BodyContext => ({
  serverProfileId: 'prod', worldGenerationId: 'world-1', connectionEpoch: 'conn-1', bodyEpoch: 'body-1',
  dimension: 'overworld', ...over,
});

const flatCells = (): Map<string, ObservedCell> => {
  const cells = new Map<string, ObservedCell>();
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      cells.set(`${x},0,${z}`, { pos: { x, y: 0, z }, cell: 'free', shape: 'air', revision: '1' });
      cells.set(`${x},-1,${z}`, { pos: { x, y: -1, z }, cell: 'blocked', shape: 'full_cube', revision: '1' });
    }
  }
  cells.set('1,0,0', { pos: { x: 1, y: 0, z: 0 }, cell: 'blocked', shape: 'full_cube', revision: '1', block: 'coal_ore' });
  return cells;
};

/**
 * A body that *claims* to be `observed-server` and returns a complete, current, apparently-usable
 * 3D observation plus a receipt that says the dig succeeded. Without a producer the runtime
 * registered, this claim must be rejected: a self-authored observation is not body evidence.
 */
function selfAssertingAdapter(overrides: Record<string, unknown> = {}) {
  const context = baseContext();
  const observation: WorldObservation = {
    context, dimension: 'overworld', revision: '1', worldRevision: '1', observedAt: 0,
    pose: { x: 0.5, y: 0, z: 0.5, yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
    supported: true, support: 'supported', freshness: 'current', gap: false,
    source: 'observed-server', threeDimensional: true, coordinateMapping: 'world-xyz',
    cells: flatCells(), inventoryEvidence: { evidence: 'complete', count: 0 },
  };
  const digBlock = vi.fn(async () => ({ accepted: true, collected: 1, items: ['coal_ore'], commandId: 'self-made' }));
  const adapter = {
    context, source: 'observed-server' as const,
    capabilities: {
      threeDimensional: true, walk: true, turn: true, stop: true,
      jump: 'none' as const, jumpMaxRise: 0, stepUp: false, controlledDrop: false,
    },
    observe: async () => observation,
    peek: () => observation,
    findBlock: async (block: string) => (block === 'coal_ore' ? { x: 1, y: 0, z: 0 } : undefined),
    digBlock,
    submit: async (plan: { commandId: string }) => ({ accepted: true, commandId: plan.commandId, observedRevision: '1' }),
    release: async () => undefined,
    ...overrides,
  };
  return { adapter, observation, digBlock };
}

describe('production gather refuses un-authorized observations', () => {
  it('rejects a self-asserting observed-server body and never dispatches a dig', async () => {
    const { adapter, digBlock } = selfAssertingAdapter();
    const result = await gatherBody(adapter as unknown as BodyAdapter, new ManualClock(), 'coal_ore', { leaseId: 'l', ownerToken: 'o' });
    // A body that was never registered as a producer cannot bind its own observation.
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('observation-binding-unavailable');
    // The fabricated "success" receipt is never requested: no dig reached the body.
    expect(digBlock).not.toHaveBeenCalled();
  });

  it('legitimate control: the same frame binds only when the runtime registered the producer', () => {
    const clock = new ManualClock();
    const { observation } = selfAssertingAdapter();
    const body = { context: baseContext(), source: 'simulated' as const };
    const producer = registerObservationProducer(body as never, clock, 'simulated');
    const frame = producer.sample(producer.bind(body as never), { ...observation, source: 'simulated' });
    // Same frame shape; it binds only because this is the SIMULATED control with a registered
    // producer. This is a control for the shape, NOT proof that an observed-server body can
    // register a producer — the observed-server case above is refused (and case 6 forbids it).
    expect(observationBinding(frame, body as never, body.context)).toBeTruthy();
    expect(currentBodyObservation(frame, body as never, body.context)).toBe(true);
  });
});

describe('a diagnostic/synthetic source is never promoted to production evidence', () => {
  it('synthetic producer binds only diagnostically and is never current', () => {
    const clock = new ManualClock();
    const context = baseContext();
    const body = { context, source: 'synthetic' as const };
    const producer = registerObservationProducer(body as never, clock, 'synthetic');
    const frame = producer.sample(producer.bind(body as never), {
      context, dimension: 'overworld', revision: '1', worldRevision: '1', observedAt: clock.now(),
      pose: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, velocity: { x: 0, y: 0, z: 0 },
      supported: true, support: 'supported', freshness: 'current', gap: false,
      source: 'synthetic', threeDimensional: true, coordinateMapping: 'world-xyz',
      cells: new Map(), inventoryEvidence: { evidence: 'complete', count: 0 },
    });
    expect(currentBodyObservation(frame, body as never, context)).toBe(false);
    expect(observationBinding(frame, body as never, context)).toBeUndefined();
    // Diagnostic display is the only path a synthetic frame is allowed to bind on.
    expect(observationBinding(frame, body as never, context, true)).toBeTruthy();
  });
});

describe('the real non-synthetic protocol projection cannot drive a production gather', () => {
  // Fixed offline byte vector from the locked 26.3 schema: a position anchor.
  const correction = '49 42 bf e0 00 00 00 00 00 00 40 50 00 00 00 00 00 00 bf f8 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 42 b4 00 00 00 00 00 00 00 00 00 00';
  const context = baseContext({ accountId: 'replay', worldGenerationId: 'replay-world' });
  const bundle = registerTargetLifecycleCandidate(new AdapterRegistry());
  const packet = (hex: string, direction: ProtocolFrame['direction'] = 'server-to-client'): ProtocolFrame => ({
    gameRelease: '26.3', protocol: 777, dataVersion: 5023, phase: 'PLAY',
    sessionId: 'sess', registryEpoch: 'reg', connectionEpoch: context.connectionEpoch, direction,
    payload: Buffer.from(hex.replaceAll(' ', ''), 'hex'),
  });

  it('advertises no walk/gather capability and refuses gatherBody', async () => {
    const clock = new ManualClock();
    const projection = new ProtocolBodyProjection({
      clock, context, sessionId: 'sess', registryEpoch: 'reg', bundle, synthetic: false, maxPoseAgeMs: 200,
    });
    expect(projection.source).toBe('observed-server');
    // In an ordinary build the real projection cannot even decode PLAY bytes without the
    // synthetic opt-in — it is never a usable production body on its own.
    expect(projection.accept(packet(correction), '1').status).toBe('unsupported');
    const bridge = new FakeClientBridge();
    attachBodyAdapter(bridge, projection);
    // Read-only projection: no walk capability, so admission refuses gather before any input.
    expect(missingSkillCapability(bridge, 'gather_blocks')).toBe('movement-unavailable');
    const result = await gatherBody(projection, clock, 'coal_ore', { leaseId: 'l', ownerToken: 'o' });
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('gather-capability-unavailable');
  });

  it('legitimate control: a writable simulated body advertises gather capability', () => {
    const { adapter } = selfAssertingAdapter();
    const body = { ...adapter, source: 'simulated' as const };
    const bridge = new FakeClientBridge();
    attachBodyAdapter(bridge, body as unknown as BodyAdapter);
    expect(missingSkillCapability(bridge, 'gather_blocks')).toBeUndefined();
  });
});

describe('producer registration boundary', () => {
  it('refuses to register an observed-server source at runtime', () => {
    expect(() => registerObservationProducer({ context: baseContext() } as never, new ManualClock(), 'observed-server' as never))
      .toThrow('observation-source-not-allowed');
  });

  it('refuses to register the same body twice', () => {
    const clock = new ManualClock();
    const body = { context: baseContext(), source: 'simulated' as const };
    registerObservationProducer(body as never, clock, 'simulated');
    expect(() => registerObservationProducer(body as never, clock, 'simulated'))
      .toThrow('observation-producer-already-registered');
  });

  it('refuses to re-bind a retired context', () => {
    const clock = new ManualClock();
    const context = baseContext({ connectionEpoch: 'c1' });
    const body = { context, source: 'simulated' as const };
    const producer = registerObservationProducer(body as never, clock, 'simulated');
    producer.bind({});
    producer.retire();
    // Move to a new epoch (allowed), then attempt to return to the retired one.
    (context as { connectionEpoch: string }).connectionEpoch = 'c2';
    producer.bind({});
    (context as { connectionEpoch: string }).connectionEpoch = 'c1';
    expect(() => producer.bind({})).toThrow('observation-context-retired');
  });
});

describe('the experimental gather path is disabled in the ordinary build', () => {
  it('refuses to run without the build-time injected pin', async () => {
    const body = {
      context: baseContext(), source: 'observed-server' as const,
      observe: async () => { throw new Error('unreachable'); }, submit: async () => ({}), release: async () => undefined,
    };
    await expect(runGatherExperiment(
      {
        body: body as never, target: [0, 0, 0], block: 'dirt', entity: 1, before: 0,
        signal: new AbortController().signal, wireComplete: () => true,
        query: async () => ({ payload: '', signature: '' }),
      },
      async () => ({}),
    )).rejects.toThrow('experimental-gather-disabled');
  });
});
