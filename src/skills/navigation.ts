import type { ClientBridgeCapabilities } from '../bridge/capabilities.js';
import { nextId, SystemClock, type Clock } from '../contracts/index.js';
import type { BodyAdapter, GatherResult, ObserveOptions, WorldObservation } from '../motor/contracts.js';
import { getAttachedBodyAdapter, isReal3DObservation, observationInventory, observationSupport, resolveTarget3D } from '../motor/contracts.js';
import type { ActionPlannerOptions } from '../motor/action-graph.js';
import type { BlockPos } from '../motor/types.js';
import { Motor3D } from '../motor/primitives.js';
import { minecraftBinding } from '../adapters/minecraft/candidate.js';
import { expectedDrop, samePoint } from '../adapters/minecraft/harvest.js';
import { approach, terrain, clearPath } from '../adapters/minecraft/step.js';
import { MotionController, type ControlBudget, type MotorFactory, type NavigationResult as BodyControllerResult, type TargetRevision } from '../motor/controller.js';
import type { BeginSkillEffect } from './skills.js';
import { observationUsable, poseBlock, poseDistance, worldFromObservation } from '../motor/route.js';
import { observationBinding, observationSequence } from '../motor/observation-authority.js';
import { gatherBinding } from '../motor/experimental-gather.js';

export type NavigationResult = { executionId: string; status: 'succeeded' | 'failed'; path: string[]; reason?: string };

/**
 * Legacy 2D planar navigation. Kept only for the explicitly simulated/legacy
 * profile and the offline demo; production movement goes through
 * `navigateToBody` and the asynchronous 3D body contract. This function must
 * never be used as evidence of 3D control.
 */
export function navigate(bridge: ClientBridgeCapabilities, target: { x: number; y: number }, budget = 3, onDispatch?: () => void): NavigationResult {
  const executionId = nextId('exec');
  const path: string[] = [];
  for (let attempt = 0; attempt <= budget; attempt++) {
    const q = [{ x: bridge.position.x, y: bridge.position.y, path: [] as string[] }];
    const seen = new Set([`${bridge.position.x},${bridge.position.y}`]);
    let found: string[] | undefined;
    while (q.length) {
      const n = q.shift()!;
      if (n.x === target.x && n.y === target.y) { found = n.path; break; }
      for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
        const x = n.x + dx, y = n.y + dy, k = `${x},${y}`;
        if (x >= 0 && y >= 0 && x < bridge.size && y < bridge.size && !seen.has(k) && bridge.cell(x, y) === 'free') { seen.add(k); q.push({ x, y, path: [...n.path, k] }); }
      }
    }
    if (!found) return { executionId, status: 'failed', path, reason: 'no-known-path' };
    try {
      for (const k of found) {
        const [x, y] = k.split(',').map(Number) as [number, number];
        const before = `${bridge.position.x},${bridge.position.y}`;
        onDispatch?.();
        bridge.walk(x, y);
        // A silent drop leaves the body in place; the step did not happen, so the route is void.
        if (`${bridge.position.x},${bridge.position.y}` === before) return { executionId, status: 'failed', path, reason: 'walk-dropped' };
        path.push(k);
      }
      // Success means the body actually reached the target, not that the planned steps ran.
      if (bridge.position.x !== target.x || bridge.position.y !== target.y) return { executionId, status: 'failed', path, reason: 'target-not-reached' };
      return { executionId, status: 'succeeded', path };
    } catch {
      if (attempt === budget) return { executionId, status: 'failed', path, reason: 'replan-budget-exhausted' };
    }
  }
  return { executionId, status: 'failed', path, reason: 'unreachable' };
}

export type BodyNavigationOptions = {
  leaseId: string;
  ownerToken: string;
  tolerance?: number;
  /** Local replan budget; defaults to the controller's bounded default. */
  maxReplans?: number;
  budget?: Partial<ControlBudget>;
  /** Planning bounds (expansions/yield slice); replanning never resets the control budget. */
  planner?: ActionPlannerOptions;
  /** Injected Motor writer factory for every executed edge. */
  motor?: MotorFactory;
  onDispatch?: () => void;
  signal?: AbortSignal;
  isPaused?: () => boolean;
  watch?: () => string | undefined;
  targetRevision?: TargetRevision;
  onLeaseRevoke?: (reason: string) => void;
  onProgress?: (stage: 'plan' | 'execute' | 'verify', completed: number, total: number, message: string) => void;
};

class BodyOperationInterrupted extends Error {
  constructor(readonly status: 'canceled' | 'failed', message: string) { super(message); }
}

/** Bound adapter calls even if the implementation ignores the supplied signal. */
export async function bodyOperation<T>(
  clock: Clock, signal: AbortSignal | undefined, name: string,
  operation: (options: ObserveOptions) => Promise<T>, timeoutMs = 1_000,
): Promise<T> {
  const controller = new AbortController();
  const deadline = clock.now() + timeoutMs;
  let timer: string | undefined;
  let wallTimer: ReturnType<typeof setTimeout> | undefined;
  let cancel: () => void = () => undefined;
  const interrupted = new Promise<never>((_, reject) => {
    const finish = (error: BodyOperationInterrupted) => {
      reject(error);
      controller.abort(error);
    };
    cancel = () => finish(new BodyOperationInterrupted('canceled', 'canceled'));
    const timeout = () => finish(new BodyOperationInterrupted('failed', `${name}-timeout`));
    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    timer = clock.schedule(deadline, timeout);
    wallTimer = setTimeout(timeout, timeoutMs);
  });
  try {
    const result = await Promise.race([interrupted, Promise.resolve().then(() => {
      if (controller.signal.aborted) throw controller.signal.reason;
      return operation({ signal: controller.signal, deadline });
    })]);
    if (controller.signal.aborted) throw controller.signal.reason;
    if (clock.now() >= deadline) throw new BodyOperationInterrupted('failed', `${name}-timeout`);
    return result;
  } finally {
    if (timer !== undefined) clock.cancel(timer);
    if (wallTimer !== undefined) clearTimeout(wallTimer);
    signal?.removeEventListener('abort', cancel);
  }
}

function readFailure(error: unknown): BodyOperationInterrupted {
  return error instanceof BodyOperationInterrupted ? error : new BodyOperationInterrupted('failed', 'body-observation-unavailable');
}

export type ResolvedNavigationTarget = { target: BlockPos; mapping: 'explicit-xyz' | 'planar-xz-current-y' | 'legacy-2d-xz'; derived: boolean; observation: WorldObservation };

/** Resolve a caller target against one observation, recording how any planar legacy input was mapped. */
export async function resolveNavigationTarget(
  body: BodyAdapter,
  target: { x: number; y: number; z?: number },
  options: { signal?: AbortSignal; clock?: Clock; timeoutMs?: number } = {},
): Promise<ResolvedNavigationTarget> {
  const clock = options.clock ?? body.clock ?? new SystemClock();
  const observation = await bodyOperation(clock, options.signal, 'observation', read => body.observe(read), options.timeoutMs);
  if (observation.dimension !== body.context.dimension) throw new BodyOperationInterrupted('failed', 'observation-dimension-mismatch');
  const usable = observationUsable(observation, { now: clock.now(), body, context: body.context, maxAgeMs: 500 });
  if (!usable.ok) throw new BodyOperationInterrupted('failed', usable.reason ?? 'observation-unavailable');
  const resolved = resolveTarget3D(observation, target);
  return { ...resolved, observation };
}

/**
 * P11/P12: plan and execute a 3D route through the injected body adapter. The
 * controller re-observes, re-validates and locally replans; this helper only
 * maps the outcome and records route evidence.
 */
export async function navigateBody(body: BodyAdapter, clock: Clock, target: BlockPos, options: BodyNavigationOptions, anchor?: WorldObservation): Promise<BodyControllerResult & { executionId: string; path: string[] }> {
  const executionId = nextId('exec');
  const controller = new MotionController(body, clock, {
    ...(options.budget ? { budget: options.budget } : {}),
    ...(options.maxReplans !== undefined ? { budget: { ...(options.budget ?? {}), maxReplans: options.maxReplans } } : {}),
    ...(options.planner ? { planner: options.planner } : {}),
    ...(options.motor ? { motor: options.motor } : {}),
    onDispatch: options.onDispatch,
    ...(options.onLeaseRevoke ? { onLeaseRevoke: options.onLeaseRevoke } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
  const result = await controller.run({
    target,
    ...(anchor ? { anchor } : {}),
    leaseId: options.leaseId,
    ownerToken: options.ownerToken,
    ...(options.tolerance !== undefined ? { tolerance: options.tolerance } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.isPaused ? { isPaused: options.isPaused } : {}),
    ...(options.watch ? { watch: options.watch } : {}),
    ...(options.targetRevision ? { targetRevision: options.targetRevision } : {}),
  });
  const path = (result.route?.steps ?? []).map(step => `${step.edge.to.x},${step.edge.to.y},${step.edge.to.z}`);
  return { ...result, executionId, path };
}

/**
 * Resolve a caller target and execute it. Explicit `z` is used verbatim; a
 * planar `x/y` is mapped explicitly to world x/z at the current y and the
 * mapping is returned, never silently padded with `z = 0`.
 */
export async function navigateToBody(
  body: BodyAdapter,
  clock: Clock,
  target: { x: number; y: number; z?: number },
  options: BodyNavigationOptions,
): Promise<BodyControllerResult & { executionId: string; path: string[]; targetMapping?: ResolvedNavigationTarget['mapping']; derivedTarget?: boolean; target: BlockPos | null }> {
  let resolved;
  try { resolved = await resolveNavigationTarget(body, target, { clock, signal: options.signal, timeoutMs: options.budget?.observeTimeoutMs }); }
  catch (error) {
    const failure = readFailure(error);
    try { options.onLeaseRevoke?.(failure.message); } catch { /* Best effort. */ }
    return failedNavigation(failure.message, failure.status);
  }
  const result = await navigateBody(body, clock, resolved.target, options, resolved.observation);
  return { ...result, targetMapping: resolved.mapping, derivedTarget: resolved.derived, target: resolved.target };
}

/** Navigate to a remembered place. Missing capability or place fails closed. */
export async function returnToPlaceBody(
  body: BodyAdapter,
  clock: Clock,
  placeId: string,
  options: BodyNavigationOptions,
): Promise<BodyControllerResult & { executionId: string; path: string[]; placeId: string }> {
  if (!body.findPlace) {
    return { ...failedNavigation('place-navigation-capability-unavailable'), placeId };
  }
  const findPlace = body.findPlace.bind(body);
  let place;
  try { place = await bodyOperation(clock, options.signal, 'place-lookup', () => findPlace(placeId)); }
  catch (error) { const failure = readFailure(error); return { ...failedNavigation(failure.message, failure.status), placeId }; }
  if (!place) return { ...failedNavigation(`unknown-place:${placeId}`), placeId };
  const result = await navigateBody(body, clock, place, options);
  return { ...result, placeId };
}

/** Choose a deterministic reachable frontier cell from the observed local volume. */
export function selectExploreTarget(body: BodyAdapter, observation: WorldObservation, radius: number, now = observation.observedAt): BlockPos | undefined {
  const usable = observationUsable(observation, { maxAgeMs: 500, now, body, context: body.context });
  if (!usable.ok || !isReal3DObservation(observation)) return undefined;
  const world = worldFromObservation(observation);
  const origin = poseBlock(observation.pose);
  let best: { pos: BlockPos; distance: number } | undefined;
  for (const cell of observation.cells.values()) {
    if (cell.cell !== 'free') continue;
    const dx = Math.abs(cell.pos.x - origin.x), dz = Math.abs(cell.pos.z - origin.z), dy = Math.abs(cell.pos.y - origin.y);
    // Only same-level frontiers are executable with the current walk/jump profile;
    // a cell one block down would need a controlled drop, which is disabled.
    if (dx > radius || dz > radius || dy !== 0) continue;
    if (dx + dz === 0) continue;
    if (world.support(cell.pos).status !== 'blocked') continue;
    if (world.queryAabb({ minX: cell.pos.x + 0.15, minY: cell.pos.y, minZ: cell.pos.z + 0.15, maxX: cell.pos.x + 0.85, maxY: cell.pos.y + 1.8, maxZ: cell.pos.z + 0.85 }).status !== 'clear') continue;
    const distance = dx + dz;
    if (!best || distance > best.distance) best = { pos: { ...cell.pos }, distance };
  }
  return best?.pos;
}

/** Observe, choose a frontier, then drive it through the same motor chain. */
export async function exploreBody(
  body: BodyAdapter,
  clock: Clock,
  radius: number,
  options: BodyNavigationOptions,
): Promise<BodyControllerResult & { executionId: string; path: string[]; exploreTarget?: BlockPos }> {
  let observation;
  try { observation = await bodyOperation(clock, options.signal, 'observation', read => body.observe(read), options.budget?.observeTimeoutMs); }
  catch (error) { const failure = readFailure(error); return failedNavigation(failure.message, failure.status); }
  const usable = observationUsable(observation, { maxAgeMs: 500, now: clock.now(), body, context: body.context });
  if (!isReal3DObservation(observation) || !usable.ok) {
    return { ...failedNavigation(usable.reason ?? 'legacy-observation-not-3d') };
  }
  const target = selectExploreTarget(body, observation, radius, clock.now());
  if (!target) {
    return { ...failedNavigation('no-executable-frontier') };
  }
  const result = await navigateBody(body, clock, target, options, observation);
  return { ...result, exploreTarget: target };
}

export type GatherBodyResult = {
  excursion?: { from: BlockPos; to: BlockPos; returned: boolean; position?: BlockPos; reason?: string };
  executionId: string;
  status: 'confirmed' | 'partial' | 'ambiguous' | 'failed' | 'canceled';
  reason?: string;
  target?: BlockPos;
  navigation?: { executionId: string; status: string; path: string[]; reason?: string };
  collected: number;
  items: string[];
  observedFree: boolean;
};

export type GatherBodyOptions = BodyNavigationOptions & {
  /** Called after navigation and immediately before the durable-effect dispatch boundary. */
  onBeforeDig?: (target: BlockPos) => void;
  beginEffect?: BeginSkillEffect;
};

/** Both domains must advance, in the same active producer binding and clock. */
function advanced(before: string | undefined, after: string | undefined): boolean {
  const left = observationSequence(before);
  const right = observationSequence(after);
  return left !== undefined && right !== undefined && right > left;
}

/**
 * P11 gather path: find an observed block, navigate to a supported standing
 * cell next to it through the motor chain, then dig.
 *
 * Confirmation needs evidence from the same frame source as the dispatch:
 *  - the target cell is explicitly `free` in a *trusted successor* observation
 *    (same binding generation, current, non-gapped, and a strictly newer
 *    revision on that cell than the pre-dispatch frame — not merely a
 *    different revision string);
 *  - the receipt acknowledges one command that really collected the item;
 *  - the frozen inventory sample of that successor grew by at least the
 *    collected count. The unversioned `body.inventory` getter is never used:
 *    it is not part of the observation the dig was decided from.
 * A disappeared block alone, a missing inventory sample and a lost/epoch-changed
 * successor are never `confirmed`.
 */
export async function gatherBody(body: BodyAdapter, clock: Clock, block: string, options: GatherBodyOptions): Promise<GatherBodyResult> {
  if (!body.reportsMotionDispatch || !body.peek || !body.findBlock || !options.beginEffect || !options.watch) return gatherAtStand(body,clock,block,options);
  const first = body.peek();
  const binding = minecraftBinding(first,body,body.context);
  if (!binding || await body.findBlock(block)) return gatherAtStand(body,clock,block,options);
  const from = poseBlock(first.pose), to = approach(from,block,terrain(first));
  if (!to) return gatherAtStand(body,clock,block,options);
  const excursion: NonNullable<GatherBodyResult['excursion']> = { from, to, returned:false };
  const route = new AbortController();
  const signal = options.signal ? AbortSignal.any([route.signal,options.signal]) : route.signal;
  const motor = new Motor3D({ body, clock, context:body.context, ownerToken:options.ownerToken, leaseId:options.leaseId,
    onDispatch:options.onDispatch, signal,
    authorizeDispatch(frame) {
      if (options.signal?.aborted || options.watch?.() || options.isPaused?.() || minecraftBinding(frame,body,body.context) !== binding
        || !observationUsable(frame,{ maxAgeMs:500, now:clock.now(), body, context:body.context }).ok) throw Error('motion-revoked');
    } }, { maxAge:3300 });
  async function move(a: BlockPos,b: BlockPos) {
    const frame = await body.observe({signal:options.signal});
    if (!samePoint(poseBlock(frame.pose),a) || !clearPath(a,b,terrain(frame))) throw Error('no-safe-return');
    const direction = { x:b.x-a.x, y:b.y-a.y, z:b.z-a.z };
    const watch = setInterval(() => {
      try { if (options.watch?.() || options.isPaused?.()) route.abort(); }
      catch { route.abort(); }
    },25);
    const result = await (direction.y===1 ? motor.jumpShort(b,direction,frame) : motor.walk(b,direction,frame))
      .finally(() => clearInterval(watch));
    if (result.status !== 'accepted') throw Error(result.reason ?? 'step-rejected');
    const landed = await body.observe({signal:options.signal});
    if (minecraftBinding(landed,body,body.context) !== binding || !advanced(frame.revision,landed.revision)
      || landed.lastCommandId !== result.receipt.commandId || !samePoint(poseBlock(landed.pose),b) || observationSupport(landed) !== 'supported') throw Error('step-unverified');
    excursion.position = poseBlock(landed.pose);
  }
  let result: GatherBodyResult | undefined;
  try {
    await move(from,to);
    const stand = await body.observe({signal:options.signal});
    if (!clearPath(to,from,terrain(stand))) throw Error('return-obstructed');
    result = await gatherAtStand(body,clock,block,options);
    await move(to,from); excursion.returned = true;
    return { ...result, excursion };
  } catch (e) {
    excursion.reason = e instanceof Error ? e.message : 'round-trip-interrupted';
    try { excursion.position = poseBlock(body.peek().pose); } catch { delete excursion.position; }
    return { executionId: result?.executionId ?? nextId('exec'), status: result?.status === 'confirmed' ? 'partial' : 'ambiguous',
      observedFree: result?.observedFree ?? false, collected:result?.collected ?? 0, items:result?.items ?? [], excursion, reason:excursion.reason };
  } finally { await motor.release(); }
}

async function gatherAtStand(body: BodyAdapter, clock: Clock, block: string, options: GatherBodyOptions): Promise<GatherBodyResult> {
  const executionId = nextId('exec');
  let target: BlockPos | undefined;
  let navigation: GatherBodyResult['navigation'];
  const result = (
    status: GatherBodyResult['status'], reason?: string,
    collected = 0, items: string[] = [], observedFree = false,
  ): GatherBodyResult => ({ executionId, status, reason, target, navigation, collected, items, observedFree });
  const look = () => bodyOperation(clock, options.signal, 'observation', read => body.observe(read), options.budget?.observeTimeoutMs);
  if (!body.findBlock || !body.digBlock) return result('failed', 'gather-capability-unavailable');
  const findBlock = body.findBlock.bind(body);
  const digBlock = body.digBlock.bind(body);
  const context = { ...body.context };
  const usable = (observation: WorldObservation) => observationUsable(observation, { maxAgeMs: 500, now: clock.now(), body, context });
  let observation: WorldObservation;
  try {
    target = await bodyOperation(clock, options.signal, 'block-lookup', () => findBlock(block));
    if (!target) return result('failed', `no-observed-block:${block}`);
    observation = await look();
  } catch (error) {
    const failure = readFailure(error);
    return result(failure.status, failure.message);
  }
  const initial = usable(observation);
  if (!isReal3DObservation(observation) || !initial.ok) return result('failed', initial.reason ?? 'legacy-observation-not-3d');

  const binding = observationBinding(observation, body, context);
  const live = !!minecraftBinding(observation, body, context);
  const stand = live ? poseBlock(observation.pose) : standingPosition(observation, target);
  if (!stand) return result('failed', 'no-supported-standing-cell');
  const current = poseBlock(observation.pose);
  if (stand.x !== current.x || stand.y !== current.y || stand.z !== current.z) {
    const moved = await navigateBody(body, clock, stand, options, observation);
    navigation = { executionId: moved.executionId, status: moved.status, path: moved.path, reason: moved.reason };
    if (moved.status !== 'confirmed') return result(moved.outcome, moved.reason ?? 'navigation-failed');
  }
  let beforeDig: WorldObservation;
  try { beforeDig = await look(); }
  catch (error) { const failure = readFailure(error); return result(failure.status, failure.message); }
  const fresh = usable(beforeDig);
  if (!isReal3DObservation(beforeDig) || !fresh.ok) return result('failed', fresh.reason ?? 'legacy-observation-not-3d');
  if (!binding || observationBinding(beforeDig, body, context) !== binding) return result('failed', 'observation-binding-changed');
  if (observationSequence(beforeDig.revision) === undefined || observationSequence(beforeDig.worldRevision) === undefined) return result('failed', 'dig-verification-revision-unavailable');
  const standing = poseBlock(beforeDig.pose);
  if (standing.x !== stand.x || standing.y !== stand.y || standing.z !== stand.z) return result('failed', 'standing-position-changed');
  const spot = target;
  const key = `${spot.x},${spot.y},${spot.z}`;
  const targetCell = beforeDig.cells.get(key);
  if (targetCell?.cell !== 'blocked' || observationSequence(targetCell.revision) === undefined || (targetCell.block !== undefined && targetCell.block !== block)) {
    return result('failed', 'target-not-observed-blocked');
  }
  if (observationSupport(beforeDig) !== 'supported') return result('failed', 'standing-position-unsupported');
  options.onBeforeDig?.(spot);
  const stopped = () => options.signal?.aborted || options.isPaused?.() ? 'canceled' : options.watch?.()
    ?? (options.targetRevision && options.targetRevision.current() !== options.targetRevision.expected ? 'target-revision-changed' : undefined);
  const commandId = nextId('dig');
  let settle: ReturnType<BeginSkillEffect> | undefined;
  let dispatched = false;
  let outcome: GatherBodyResult | undefined;
  let evidence: Record<string, unknown> = {};
  // The isolated witness needs time for a server pickup, not an older frame.
  // Freeze the count while the baseline is current, immediately at dispatch.
  const witnessed = live || gatherBinding(beforeDig, body, context) === binding;
  let witnessedCount: number | undefined;
  try {
    const receipt = await bodyOperation(clock, options.signal, 'dig-dispatch', request => {
      const beforeDispatch = () => {
        const current = usable(beforeDig);
        const denied = stopped();
        const latest = body.peek?.();
        if (request.signal?.aborted || request.deadline !== undefined && clock.now() >= request.deadline
          || !current.ok || denied || !latest || !usable(latest).ok || observationBinding(latest, body, context) !== binding
          || latest.revision !== beforeDig.revision || latest.worldRevision !== beforeDig.worldRevision || latest.observedAt !== beforeDig.observedAt) {
          throw new BodyOperationInterrupted('failed', current.reason ?? denied ?? 'dig-authority-revoked');
        }
        if (dispatched) throw new Error('dig-already-dispatched');
        if (witnessed) {
          const inventory = observationInventory(beforeDig);
          if (inventory.status !== 'complete' || (live ? minecraftBinding : gatherBinding)(beforeDig, body, context) !== binding)
            throw new BodyOperationInterrupted('failed', 'dig-baseline-unavailable');
          witnessedCount = inventory.count;
        }
        settle = options.beginEffect?.(spot, { commandId, baseline: beforeDig });
        dispatched = true;
      };
      return digBlock(spot, block, { ...request, commandId, beforeDispatch, ...(live ? { beforeFinish() {
        const reason = stopped();
        if (reason || !settle || !dispatched) throw new Error(reason ?? 'dig-barrier-unavailable');
      } } : {}) });
    }, witnessed ? 8_000 : undefined);
    if (!dispatched) return result('failed', 'dig-not-dispatched');
    evidence = { commandId: receipt.commandId };
    if (receipt.ambiguous || (receipt.accepted && receipt.commandId !== commandId)) {
      outcome = result('ambiguous', 'dig-receipt-indeterminate');
    } else if (!receipt.accepted) {
      outcome = result('failed', 'dig-rejected');
    } else {
      let after: WorldObservation | undefined;
      try { after = await look(); }
      catch (error) {
        // A dispatch already crossed the barrier: a lost successor sample is ambiguous, never confirmed.
        const failure = readFailure(error);
        outcome = result('ambiguous', failure.message === 'body-observation-unavailable' ? 'dig-verification-unavailable' : failure.message);
        evidence = { ...evidence, verification: 'unavailable' };
      }
      if (after !== undefined) {
        const revoked = stopped();
        const verification = verifyGatherSuccessor(beforeDig, after, key, receipt,
          value => revoked ? { ok: false, reason: revoked } : usable(value), binding, witnessedCount);
        outcome = result(verification.status, verification.reason, verification.collected, verification.items, verification.observedFree);
        evidence = { ...evidence, ...verification.evidence, collected: receipt.collected, observation: after };
      }
    }
  } catch (error) {
    if (!dispatched) {
      if (!(error instanceof BodyOperationInterrupted)) throw error;
      return result(error.status, error.message);
    }
    outcome = result('ambiguous', error instanceof BodyOperationInterrupted ? error.message : 'dig-dispatch-or-verification-failed');
  }
  const settled = outcome ?? result('ambiguous', 'dig-dispatch-or-verification-failed');
  settle?.(settled.status, { ...evidence, reason: settled.reason });
  return settled;
}


/**
 * Classify one post-dispatch observation against the pre-dispatch frame. The
 * only `confirmed` path needs: a trusted successor frame from the same binding
 * generation (explicitly current, non-gapped, and a strictly newer revision on
 * the dug cell), the target cell explicitly free, positive collection evidence
 * from the receipt, and a frozen inventory sample that grew by at least that
 * many items.
 */
function verifyGatherSuccessor(
  before: WorldObservation,
  after: WorldObservation,
  key: string,
  receipt: GatherResult,
  usable: (observation: WorldObservation) => { ok: boolean; reason?: string },
  binding: NonNullable<ReturnType<typeof observationBinding>>,
  witnessedCount?: number,
): { status: GatherBodyResult['status']; reason?: string; collected: number; items: string[]; observedFree: boolean; evidence: Record<string, unknown> } {
  const collected = Number.isInteger(receipt.collected) && receipt.collected > 0 ? receipt.collected : 0;
  const items = Array.isArray(receipt.items) ? receipt.items : [];
  const currentEvidence = usable(after);
  const target = after.cells.get(key);
  const successor = observationBinding(after) === binding && after.observedAt > before.observedAt
    && advanced(before.revision, after.revision) && advanced(before.worldRevision, after.worldRevision)
    && advanced(before.cells.get(key)?.revision, target?.revision);
  if (!currentEvidence.ok || !successor) {
    return { status: 'ambiguous', reason: currentEvidence.reason ?? 'dig-verification-not-successor',
      collected: 0, items: [], observedFree: false, evidence: { verification: 'no-trusted-successor' } };
  }
  const observedFree = target?.cell === 'free';
  const inventoryBefore = witnessedCount === undefined ? observationInventory(before) : { status: 'complete' as const, count: witnessedCount };
  const inventoryAfter = observationInventory(after);
  const inventoryDelta = inventoryAfter.status === 'complete' && inventoryBefore.status === 'complete'
    ? inventoryAfter.count - inventoryBefore.count
    : undefined;
  const evidence = {
    observedFree, inventoryDelta, inventoryEvidence: inventoryAfter.status,
    ...(inventoryAfter.status === 'complete' ? {} : { inventoryEvidenceReason: inventoryAfter.reason }),
    beforeRevision: before.revision, afterRevision: after.revision,
  };
  if (!observedFree) return { status: 'partial', reason: 'target-not-observed-free', collected, items, observedFree, evidence };
  const original = before.cells.get(key)?.block;
  if (witnessedCount !== undefined && (inventoryDelta !== 1 || collected !== 1 || items.length !== 1
      || items[0] !== (minecraftBinding(after) ? expectedDrop(original) : original) || after.lastCommandId !== receipt.commandId)) {
    return { status: 'ambiguous', reason: 'witnessed-collection-mismatch', collected: 0, items: [], observedFree, evidence };
  }
  if (collected === 0 || items.length < collected) return { status: 'partial', reason: 'collection-not-observed', collected, items, observedFree, evidence };
  if (inventoryDelta === undefined || inventoryDelta < collected) return { status: 'partial', reason: 'inventory-delta-unconfirmed', collected, items, observedFree, evidence };
  return { status: 'confirmed', collected, items, observedFree, evidence };
}

function standingPosition(observation: WorldObservation, target: BlockPos): BlockPos | undefined {
  const world = worldFromObservation(observation);
  const origin = poseBlock(observation.pose);
  let best: { pos: BlockPos; distance: number } | undefined;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]] as const) {
    const pos = { x: target.x + dx, y: target.y + dy, z: target.z + dz };
    if (world.get(pos).cell !== 'free' && !(pos.x === origin.x && pos.y === origin.y && pos.z === origin.z)) continue;
    if (world.support(pos).status !== 'blocked') continue;
    const clearance = world.queryAabb({ minX: pos.x + 0.15, minY: pos.y, minZ: pos.z + 0.15, maxX: pos.x + 0.85, maxY: pos.y + 1.8, maxZ: pos.z + 0.85 });
    if (clearance.status !== 'clear') continue;
    const distance = Math.abs(pos.x - origin.x) + Math.abs(pos.y - origin.y) + Math.abs(pos.z - origin.z);
    if (!best || distance < best.distance) best = { pos, distance };
  }
  return best?.pos;
}

/** Map a controller result onto the skill contract shape used by `skills.ts`. */
export function toSkillResult(result: BodyControllerResult & { path?: string[]; reason?: string }): { ok: boolean; outcome: 'confirmed' | 'partial' | 'ambiguous' | 'failed' | 'canceled'; value?: unknown; reason?: string } {
  const outcome = result.outcome;
  return outcome === 'confirmed'
    ? { ok: true, outcome, value: result }
    : { ok: false, outcome, value: result, ...(result.reason ? { reason: result.reason } : {}) };
}

export type BodySkillResult = { ok: boolean; outcome: 'confirmed' | 'partial' | 'ambiguous' | 'failed' | 'canceled'; value?: unknown; reason?: string };
export type BodySkillContext = {
  bridge: object;
  lease: { leaseId: string; owner: string };
  report: (progress: { stage: 'prepare' | 'dispatch' | 'verify' | 'complete'; completed: number; total?: number; message?: string }) => void;
  beginEffect?: BeginSkillEffect;
  watch?: () => string | undefined;
  isCanceled?: () => boolean;
  isPaused?: () => boolean;
  /** Executor/lifecycle abort signal; forwarded to every 3D observe and controller run. */
  signal?: AbortSignal;
  clock?: Clock;
  motor?: MotorFactory;
  onDispatch?: () => void;
};

/**
 * Production skill adapter. `skills.ts` only needs to call this when an
 * attached BodyAdapter exists:
 *
 *   const body = getAttachedBodyAdapter(ctx.bridge);
 *   if (body) return navigateToSkill(ctx, target);
 *
 * It fails closed when a 3D body is attached but no clock is supplied.
 */
export async function navigateToSkill(ctx: BodySkillContext, target: { x: number; y: number; z?: number }, budget = 3): Promise<BodySkillResult> {
  const body = getAttachedBodyAdapter(ctx.bridge);
  if (!body) return { ok: false, outcome: 'failed', reason: 'body-adapter-unavailable' };
  const clock = body.clock ?? ctx.clock;
  if (!clock) return { ok: false, outcome: 'failed', reason: 'clock-required' };
  const result = await navigateToBody(body, clock, target, {
    leaseId: ctx.lease.leaseId,
    ownerToken: ctx.lease.owner,
    maxReplans: budget,
    ...(ctx.signal ? { signal: ctx.signal } : {}),
    ...(ctx.motor ? { motor: ctx.motor } : {}), onDispatch: ctx.onDispatch,
    watch: ctx.watch,
    ...(ctx.isPaused ?? ctx.isCanceled ? { isPaused: ctx.isPaused ?? ctx.isCanceled } : {}),
    onProgress: (stage, completed, total, message) => ctx.report({ stage: stage === 'plan' ? 'dispatch' : 'verify', completed, total, message }),
  });
  return toSkillResult(result);
}

export async function returnToPlaceSkill(ctx: BodySkillContext, placeId: string, budget = 3): Promise<BodySkillResult> {
  const body = getAttachedBodyAdapter(ctx.bridge);
  if (!body) return { ok: false, outcome: 'failed', reason: 'body-adapter-unavailable' };
  const clock = body.clock ?? ctx.clock;
  if (!clock) return { ok: false, outcome: 'failed', reason: 'clock-required' };
  const result = await returnToPlaceBody(body, clock, placeId, { leaseId: ctx.lease.leaseId, ownerToken: ctx.lease.owner, maxReplans: budget, watch: ctx.watch, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.motor ? { motor: ctx.motor } : {}), onDispatch: ctx.onDispatch, ...(ctx.isPaused ?? ctx.isCanceled ? { isPaused: ctx.isPaused ?? ctx.isCanceled } : {}) });
  return toSkillResult(result);
}

export async function exploreAreaSkill(ctx: BodySkillContext, radius: number, budget = 3): Promise<BodySkillResult> {
  const body = getAttachedBodyAdapter(ctx.bridge);
  if (!body) return { ok: false, outcome: 'failed', reason: 'body-adapter-unavailable' };
  const clock = body.clock ?? ctx.clock;
  if (!clock) return { ok: false, outcome: 'failed', reason: 'clock-required' };
  const result = await exploreBody(body, clock, radius, { leaseId: ctx.lease.leaseId, ownerToken: ctx.lease.owner, maxReplans: budget, watch: ctx.watch, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.motor ? { motor: ctx.motor } : {}), onDispatch: ctx.onDispatch, ...(ctx.isPaused ?? ctx.isCanceled ? { isPaused: ctx.isPaused ?? ctx.isCanceled } : {}) });
  return toSkillResult(result);
}

export async function gatherBlocksSkill(ctx: BodySkillContext, block: string, budget = 3): Promise<BodySkillResult> {
  const body = getAttachedBodyAdapter(ctx.bridge);
  if (!body) return { ok: false, outcome: 'failed', reason: 'body-adapter-unavailable' };
  const clock = body.clock ?? ctx.clock;
  if (!clock) return { ok: false, outcome: 'failed', reason: 'clock-required' };
  const result = await gatherBody(body, clock, block, { leaseId: ctx.lease.leaseId, ownerToken: ctx.lease.owner, maxReplans: budget, watch: ctx.watch, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.motor ? { motor: ctx.motor } : {}), onDispatch: ctx.onDispatch, ...(ctx.isPaused ?? ctx.isCanceled ? { isPaused: ctx.isPaused ?? ctx.isCanceled } : {}), beginEffect: ctx.beginEffect, onBeforeDig: () => ctx.report({ stage: 'dispatch', completed: 0, total: 1, message: 'dig' }) });
  const outcome = result.status;
  return outcome === 'confirmed'
    ? { ok: true, outcome, value: result }
    : { ok: false, outcome, value: result, ...(result.reason ? { reason: result.reason } : {}) };
}

/** Distance from the body to the target block center; helper for diagnostics/tests. */
export function targetDistance(observation: WorldObservation, target: BlockPos): number {
  return poseDistance(observation.pose, { x: target.x + 0.5, y: target.y, z: target.z + 0.5, yaw: 0, pitch: 0 });
}

function failedNavigation(reason: string, status: 'failed' | 'canceled' = 'failed'): BodyControllerResult & { executionId: string; path: string[] } {
  return {
    executionId: nextId('exec'), status, outcome: status, reason, reasonCode: reason,
    pose: null, ticks: 0, replans: 0, released: true,
    target: null,
    evidence: 'simulated-control-loop', temporaryFailures: [], path: [],
  };
}

type WorldWrite = ({ skill: 'place_block'; block: string } & BlockPos) | ({ skill: 'interact' } & BlockPos) | { skill: 'attack'; entityId: number };

/** The gateway verifies the observed change, not the void dispatch result. */
export async function worldWriteSkill(ctx: BodySkillContext, action: WorldWrite): Promise<BodySkillResult> {
  const body = getAttachedBodyAdapter(ctx.bridge);
  const clock = body?.clock ?? ctx.clock;
  const method = action.skill === 'place_block' ? 'place' : action.skill;
  const begin = ctx.beginEffect;
  if (!body?.peek || !body[method] || !clock || !begin) return { ok: false, outcome: 'failed', reason: `${method}-unavailable` };
  const look = () => bodyOperation(clock, ctx.signal, 'observation', request => body.observe(request));
  const commandId = nextId(method);
  const pos = action.skill === 'attack' ? undefined : { x: action.x, y: action.y, z: action.z };
  let settle: ReturnType<BeginSkillEffect> | undefined;
  let active = true;
  try {
    const baseline = await look();
    ctx.report({ stage: 'dispatch', completed: 0, total: 1 });
    await bodyOperation(clock, ctx.signal, `${method}-dispatch`, request => {
      const beforeDispatch = () => {
        if (!active || settle || request.signal?.aborted || clock.now() >= request.deadline! || ctx.watch?.()) throw new Error('dispatch-revoked');
        settle = begin(pos, { commandId, baseline });
      };
      const options = { ...request, commandId, beforeDispatch };
      switch (action.skill) {
        case 'place_block': return body.place!(pos!, action.block, options);
        case 'interact': return body.interact!(pos!, options);
        case 'attack': return body.attack!(action.entityId, options);
      }
    });
    active = false;
    if (!settle) return { ok: false, outcome: 'failed', reason: 'not-dispatched' };
    ctx.report({ stage: 'verify', completed: 1, total: 1 });
    const observation = await look();
    settle('confirmed', { commandId, observation });
    return { ok: true, outcome: 'confirmed', value: { commandId } };
  } catch (error) {
    // The router drains unresolved barriers as ambiguous with the original CAS.
    return { ok: false, outcome: settle ? 'ambiguous' : 'failed', reason: error instanceof Error ? error.message : 'world-write-unavailable' };
  } finally { active = false; }
}
