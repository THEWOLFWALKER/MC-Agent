import { describe, expect, it, vi } from 'vitest';
import { ActionPlanner } from '../../src/motor/action-graph.js';
import { MovementWindow } from '../../src/motor/route.js';
import { navigateBody } from '../../src/skills/navigation.js';
import { buildWorld, makeFixture, mcContext, type Fixture } from '../fixtures/mc-feedback-fixture.js';

const nav = { leaseId: 'fixture-lease', ownerToken: 'fixture-owner' };
// Keep this injected sink's plan live for the entire fault window. Production
// observation age and plan expiry are not extended for this experiment.
const wedgeNav = { ...nav, budget: { observationMaxAgeMs: 2500 } };
const goal = { x: 2, y: 0, z: 0 };
const moves = (f: Fixture) => f.sink.flatMap(entry => entry.toward ? [entry.toward] : []);

// Simulate lost traction below the MotionPlan sink. Accepted commands still hold
// their owner and the real fixture produces new pose samples on every tick.
function wedge(firstOnly = false, x = 0.5) {
  const f = makeFixture({ start: { x }, world: buildWorld(mcContext, { radius: 2, width: 1 }) });
  const submit = f.body.submit.bind(f.body);
  const release = f.adapter.release.bind(f.adapter);
  const holds: number[] = [];
  let since: number | undefined;
  f.body.submit = (plan, dispatch) => {
    if (!plan.delta.forward && !plan.delta.strafe || firstOnly && holds.length) return submit(plan, dispatch);
    since = f.clock.now();
    return submit({ ...plan, delta: {} }, dispatch);
  };
  f.adapter.release = async owner => {
    if (since !== undefined) { holds.push(f.body.activePlanCount === 1 ? f.clock.now() - since : -1); since = undefined; }
    await release(owner);
  };
  return { ...f, holds };
}

describe('P4.2 simulated navigation recovery', () => {
  it('uses rolling displacement, not ticks or the path travelled by jitter', () => {
    const pose = { x: 0.5, y: 0, z: 0.5, yaw: 0, pitch: 0 };
    const window = new MovementWindow(100, pose);
    expect(window.stalled(1100, { ...pose, x: 0.58 })).toBe(false);
    expect(window.stalled(2099, pose)).toBe(false);
    expect(window.stalled(2100, { ...pose, x: 0.6 })).toBe(false);
    expect(window.stalled(3100, { ...pose, x: 0.679 })).toBe(true);
  });

  it('also releases a wedged same-cell correction at 2s without issuing another walk', async () => {
    const f = wedge(false, 0.1);
    const result = await navigateBody(f.adapter, f.clock, { x: 0, y: 0, z: 0 }, wedgeNav);
    expect(f.holds).toEqual([2000]);
    expect(moves(f)).toHaveLength(1);
    expect(result.outcome).toBe('partial');
  });

  it('releases a held edge on the first obstructed sample and detours', async () => {
    const f = makeFixture();
    const advance = f.adapter.advance.bind(f.adapter);
    const release = f.adapter.release.bind(f.adapter);
    let releasedAt: number | undefined;
    f.adapter.advance = ticks => {
      if (!f.body.ticks) for (const y of [0, 1]) f.world.setBlock({ x: 1, y, z: 0 });
      advance(ticks);
    };
    f.adapter.release = owner => { releasedAt ??= f.body.ticks; return release(owner); };
    const result = await navigateBody(f.adapter, f.clock, goal, nav);
    expect(releasedAt).toBe(1);
    expect(result).toMatchObject({ outcome: 'confirmed', replans: 1, released: true });
    expect(moves(f)[1]?.z).not.toBe(0);
    expect(f.body.ownerToken).toBeUndefined();
  });

  it('reobserves unknown floor with inputs released and resumes only on geometry evidence', async () => {
    const f = makeFixture({ world: buildWorld(mcContext, { width: 0 }) });
    const floor = { x: 1, y: -1, z: 0 };
    f.world.setUnknown(floor);
    const release = f.adapter.release.bind(f.adapter);
    f.adapter.release = async owner => {
      await release(owner);
      if (!f.sink.length) f.world.setBlock(floor);
    };
    const result = await navigateBody(f.adapter, f.clock, goal, nav);
    expect(result).toMatchObject({ outcome: 'confirmed', replans: 1 });
    // The final approach can issue an additional same-cell correction.
    expect(moves(f).slice(0, 2)).toEqual([{ x: 1, y: 0, z: 0 }, goal]);
    expect(moves(f).slice(2).every(p => p.x === 2 && p.y === 0 && p.z === 0)).toBe(true);
  });

  it('releases after 2s, tries a different edge once and stops on a second wedge', async () => {
    const f = wedge();
    const result = await navigateBody(f.adapter, f.clock, goal, wedgeNav);
    expect(f.holds).toEqual([2000, 2000]);
    expect(moves(f)).toHaveLength(2);
    expect(moves(f)[1]).not.toEqual(moves(f)[0]);
    expect(result).toMatchObject({ outcome: 'failed', reason: 'stall-recovery-budget-exhausted', replans: 1, released: true });
    expect(f.body.ownerToken).toBeUndefined();
  });

  it('reobserves after release and can complete a viable alternative', async () => {
    const f = wedge(true);
    const result = await navigateBody(f.adapter, f.clock, goal, wedgeNav);
    expect(f.holds).toEqual([2000]);
    expect(result).toMatchObject({ outcome: 'confirmed', replans: 1 });
    expect(moves(f)[1]?.z).not.toBe(0);
  });

  it.each(['cancel', 'lost-release'] as const)('never restarts after %s at recovery', async fault => {
    const f = wedge();
    const cancel = new AbortController();
    const release = f.adapter.release.bind(f.adapter);
    f.adapter.release = async owner => {
      await release(owner);
      if (fault === 'cancel') cancel.abort();
      else throw new Error('release ack lost');
    };
    const result = await navigateBody(f.adapter, f.clock, goal, { ...wedgeNav, signal: cancel.signal });
    expect(moves(f)).toHaveLength(1);
    expect(result.outcome).toBe(fault === 'cancel' ? 'canceled' : 'ambiguous');
    expect(result.released).toBe(fault === 'cancel');
    expect(f.body.ownerToken).toBeUndefined();
  });

  it.each(['support', 'drift', 'epoch', 'frozen', 'no-advance'] as const)('rechecks %s on a settled sample after terminal release', async fault => {
    const f = makeFixture({ context: { ...mcContext } });
    const release = f.adapter.release.bind(f.adapter);
    let injected = false;
    f.adapter.release = async owner => {
      await release(owner);
      if (f.sink.at(-1)?.commandId !== `stop-${nav.ownerToken}`) return;
      injected = true;
      if (fault === 'frozen') f.adapter.advance = () => undefined;
      if (fault === 'no-advance') Object.defineProperty(f.adapter, 'advance', { value: undefined });
      if (fault === 'support') f.world.setUnknown({ ...goal, y: -1 });
      if (fault === 'epoch') f.adapter.context.bodyEpoch = 'reconnected';
      if (fault === 'drift') f.body.injectCorrection({ pose: { ...f.body.currentPose, x: 2.7 }, reason: 'coasting', revision: '1' });
    };
    const result = await navigateBody(f.adapter, f.clock, goal, nav);
    expect(injected).toBe(true);
    expect(result.outcome).toBe('ambiguous');
    expect(f.body.ownerToken).toBeUndefined();
  });

  it('does not treat an observation timeout as arrival', async () => {
    const f = makeFixture();
    f.adapter.observe = () => new Promise(() => { f.clock.advance(250); });
    const result = await navigateBody(f.adapter, f.clock, goal, nav);
    expect(result).toMatchObject({ outcome: 'partial', reason: 'observation-timeout', released: true });
    expect(f.sink).toHaveLength(0);
  });
});

describe('P4.2 synthetic terrain, three spawn lanes per profile', () => {
  // Five trials per case vary spawn lane and facing, not real world seeds.
  for (const terrain of ['step', 'pit', 'wall', 'unknown', 'occupied'] as const) {
    it.each([-1, 0, 1, -1, 1].map((z, i) => ({ z, yaw: i * 45 })))(`${terrain} lane $z yaw $yaw`, async ({ z, yaw }) => {
      const world = buildWorld(mcContext, { radius: 2, width: terrain === 'unknown' ? 1 : 2 });
      const f = makeFixture({ world, start: { z: z + 0.5, yaw } });
      if (terrain === 'step') world.setBlock({ x: 1, y: 0, z });
      if (terrain === 'pit') world.setAir({ x: 1, y: -1, z });
      if (terrain === 'unknown') for (const lane of [-1, 0, 1]) world.setUnknown({ x: 1, y: -1, z: lane });
      const target = terrain === 'step' ? { x: 1, y: 1, z } : { ...goal, z };
      if (terrain === 'occupied') world.setBlock(target);
      const result = await navigateBody(f.adapter, f.clock, target, {
        ...nav, onProgress: stage => {
          if (stage === 'plan' && terrain === 'wall' && world.get({ x: 1, y: 0, z }).cell === 'free') {
            for (const y of [0, 1]) world.setBlock({ x: 1, y, z });
          }
        },
      });
      expect(f.body.ownerToken).toBeUndefined();
      if (terrain === 'occupied') {
        expect(result).toMatchObject({ outcome: 'failed', reasonCode: 'plan:NO_PATH_IN_KNOWN_GRAPH', replans: 0 });
        expect(f.sink).toHaveLength(0);
        return;
      }
      if (terrain === 'unknown') {
        expect(result).toMatchObject({ outcome: 'partial', reasonCode: 'plan:NEEDS_OBSERVATION', replans: 0 });
        expect(f.sink).toHaveLength(0);
        return;
      }
      expect(result.outcome).toBe('confirmed');
      expect(Math.hypot(f.body.currentPose.x - target.x - 0.5, f.body.currentPose.y - target.y, f.body.currentPose.z - z - 0.5)).toBeLessThanOrEqual(0.25);
      if (terrain === 'step') expect(f.body.jumpStats.accepted).toBe(1);
      else expect(moves(f)).not.toContainEqual({ x: 1, y: 0, z });
      if (terrain === 'wall') expect(result.replans).toBe(1);
    });
  }

  it('distinguishes observed head collision from missing clearance and honors interruption', async () => {
    const { world } = makeFixture();
    const start = { x: 0, y: 0, z: 0 }, head = { ...goal, y: 1 };
    const planner = new ActionPlanner(world);
    world.setBlock(head);
    expect(planner.plan(start, goal)).toMatchObject({ status: 'NO_PATH_IN_KNOWN_GRAPH', reason: 'target-blocked:2,0,0', expanded: 0, edges: [] });
    expect(new ActionPlanner(world, 0).plan(start, goal).status).toBe('NO_PATH_IN_KNOWN_GRAPH');
    expect(await planner.planRouteAsync(start, goal, { deadline: 0, now: () => 0 })).toMatchObject({ status: 'BUDGET_EXHAUSTED' });
    expect(await planner.planRouteAsync(start, goal, { signal: AbortSignal.abort() })).toMatchObject({ status: 'CANCELED' });
    world.setUnknown(goal); // An inconclusive clearance query is not a collision.
    expect(planner.plan(start, goal).status).toBe('NEEDS_OBSERVATION');
    world.setAir(goal);
    world.setBlock(head, 'upper_slab');
    expect(planner.plan(start, goal).status).toBe('NO_PATH_IN_KNOWN_GRAPH');
    world.setUnsupported(head);
    const unsupported = planner.plan(start, goal);
    expect(unsupported.reason).not.toMatch(/^target-blocked/);
    expect(unsupported.status).not.toBe('COMPLETE');
    expect(unsupported.edges).toEqual([]);
    world.setUnknown(head);
    expect(planner.plan(start, goal).status).toBe('NEEDS_OBSERVATION');
    world.setAir(head);
    expect(planner.plan(start, goal).status).toBe('COMPLETE');
    expect(new ActionPlanner(world, 0).plan(start, goal).status).toBe('BUDGET_EXHAUSTED');
  });

  it.each(['PARTIAL', 'BUDGET_EXHAUSTED', 'NO_PATH_IN_KNOWN_GRAPH'] as const)('does not execute %s', async status => {
    const f = makeFixture();
    // PARTIAL is reserved by NavRoute; the local planner does not emit it yet.
    // Feed a real route with a tempting non-empty prefix into that contract.
    const route = new ActionPlanner(f.world).planRoute({ x: 0, y: 0, z: 0 }, goal);
    expect(route.steps).toHaveLength(2);
    if (status === 'NO_PATH_IN_KNOWN_GRAPH') f.world.setBlock({ x: 0, y: 1, z: 0 });
    const partial = status === 'PARTIAL' ? vi.spyOn(ActionPlanner.prototype, 'planRouteAsync').mockResolvedValueOnce({ ...route, status, steps: route.steps.slice(0, 1) }) : undefined;
    try {
      const result = await navigateBody(f.adapter, f.clock, goal, { ...nav, planner: { maxExpansions: 1 } });
      expect(result.reasonCode).toBe(`plan:${status}`);
      expect(result.outcome).toBe(status === 'NO_PATH_IN_KNOWN_GRAPH' ? 'failed' : 'partial');
      expect(f.sink).toHaveLength(0);
    } finally { partial?.mockRestore(); }
  });
});
