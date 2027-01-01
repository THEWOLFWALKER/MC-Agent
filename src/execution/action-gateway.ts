import { isDeepStrictEqual } from 'node:util';
import { craftSample, canCraft, verifiedCraft } from '../skills/inventory-craft.js';
import type { BodyContext } from '../contracts/index.js';
import { bodyContextKey } from '../contracts/context.js';
import { currentBodyObservation, getAttachedBodyAdapter, observationInventory, planarInventory, type WorldObservation } from '../motor/contracts.js';
import { observationSequence } from '../motor/observation-authority.js';
import { FakeClientBridge } from '../bridge/fake/index.js';
import { chatDeliveryEvidence, type ChatReceipt, type ClientBridgeCapabilities } from '../bridge/capabilities.js';
import type { SQLiteStore } from '../persistence/store.js';
import type { EventHub } from '../diagnostics/events.js';
import { EffectCoordinator, statusForOutcome, type EffectOutcome, type EffectWriteResult } from './effect-coordinator.js';

/**
 * ActionGateway — the single write entry point every skill (including chat/UI
 * control) goes through to register and settle effects (S04 / FEC-35).
 *
 * Before this existed the router wrote effect rows inline with one aggregated
 * `effectId` per skill call. That parallel legacy write path is deleted: the
 * gateway is now the only place that calls `store.addEffect` / `transitionEffect`.
 *
 * Responsibilities:
 *  - prepare the durable barrier before a skill calls the body input port;
 *  - support per-dig attribution for `gather_blocks(count>1)` by minting one
 *    effect per dig, keyed on `logical_action_id` / `action_ordinal`;
 *  - funnel every settlement through the EffectCoordinator so an unknown or
 *    ambiguous effect is never reported as success.
 *
 * The gateway holds no lease and runs no execution loop: the Executor still owns
 * leases and execution status.
 */

/** A single effect the gateway manages, with the logical identity used for attribution. */
export type ManagedEffect = {
  effectId: string;
  logicalActionId: string;
  actionOrdinal: number;
  status: string;
  revision: number;
};

export type ActionGatewayOptions = {
  bridge?: ClientBridgeCapabilities;
  events?: EventHub;
  /** Actor recorded in the append-only effect transition log. */
  actor?: string;
};

export class ActionGateway {
  private readonly coordinator: EffectCoordinator;
  private readonly effects = new Map<string, ManagedEffect>();

  constructor(
    private readonly store: SQLiteStore,
    private readonly context: () => BodyContext,
    private readonly options: ActionGatewayOptions = {},
  ) {
    this.coordinator = new EffectCoordinator(store, {
      ...(options.events ? { events: options.events } : {}),
      ...(options.actor ? { actor: options.actor } : {}),
    });
  }

  /**
   * Prepare one effect. `logicalActionId` groups the effects of a single logical
   * action (for example one `gather_blocks` call); `actionOrdinal` orders the
   * per-dig effects inside that group so the unique index
   * `(execution_id, logical_action_id, action_ordinal)` holds. Every prepared
   * effect is tracked so later settlement can address it by id.
   */
  prepareEffect(input: {
    effectId: string;
    executionId: string;
    intent: unknown;
    logicalActionId: string;
    actionOrdinal: number;
    parentEffectId?: string;
  }): ManagedEffect | EffectWriteResult {
    try {
      const effect = this.coordinator.prepare({
        effectId: input.effectId,
        executionId: input.executionId,
        context: this.context(),
        intent: input.intent,
        logicalActionId: input.logicalActionId,
        actionOrdinal: input.actionOrdinal,
        ...(input.parentEffectId === undefined ? {} : { parentEffectId: input.parentEffectId }),
      });
      const managed: ManagedEffect = {
        effectId: effect.effectId,
        logicalActionId: String(effect.logicalActionId ?? `single:${effect.effectId}`),
        actionOrdinal: Number(effect.actionOrdinal ?? 0),
        status: String(effect.status),
        revision: Number(effect.revision ?? 0),
      };
      this.effects.set(managed.effectId, managed);
      return managed;
    } catch (error) {
      // A duplicate logical key (already prepared) or an id conflict is surfaced, not swallowed.
      return { status: 'invalid', reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Cross the dispatch barrier for one effect. */
  markDispatched(effectId: string, evidence: unknown, options: { expectedRevision?: number } = {}): EffectWriteResult {
    const effect = this.store.getEffect(effectId);
    const dispatch = evidence as { commandId?: string; baseline?: WorldObservation } | undefined;
    if (effect?.intent?.kind === 'craft') {
      const managed = this.effects.get(effectId);
      const bridge = this.options.bridge;
      const baseline = bridge && dispatch?.baseline && craftSample(bridge, dispatch.baseline);
      if (!bridge || effect.status !== 'prepared' || managed?.status !== 'prepared' || managed.revision !== effect.revision
        || options.expectedRevision !== effect.revision || !dispatch?.commandId || dispatch.commandId !== effectId
        || !baseline || baseline.commandId === dispatch.commandId || !canCraft(effect.intent.recipe, baseline)
        || !isDeepStrictEqual(baseline, craftSample(bridge)) || bodyContextKey(effect.context) !== bodyContextKey(this.context())) {
        return { status: 'invalid', reason: 'craft-baseline-untrusted', effect };
      }
      evidence = { ...dispatch, baseline };
    }
    if (effect && isWorldWrite(effect.intent) && this.options.bridge) {
      const managed = this.effects.get(effectId);
      if (effect.status !== 'prepared' || managed?.status !== 'prepared' || managed.revision !== effect.revision) {
        return { status: 'invalid', reason: 'effect-dispatch-unowned', effect };
      }
      const bridge = this.options.bridge;
      const body = getAttachedBodyAdapter(bridge);
      const baseline = sample(bridge, effect.intent, dispatch?.baseline);
      const latest = body ? sample(bridge, effect.intent, body.peek?.()) : baseline;
      if (!dispatch?.commandId || !baseline || !validStart(effect.intent, baseline)
        || JSON.stringify(latest) !== JSON.stringify(baseline) || bodyContextKey(effect.context) !== bodyContextKey(this.context())) {
        return { status: 'invalid', reason: 'effect-baseline-untrusted', effect };
      }
      evidence = { ...dispatch, baseline };
    }
    const result = this.coordinator.markDispatched(effectId, evidence, options);
    if (result.status === 'applied') this.sync(effectId);
    return result;
  }

  /**
   * Settle one effect from an execution outcome. `prepared` effects that never
   * crossed the barrier are preserved as `prepared`; anything else non-confirmed
   * is `ambiguous`. Never reports success for an unknown outcome.
   */
  settleEffect(effectId: string, outcome: EffectOutcome, evidence: unknown, options: { expectedRevision?: number } = {}): EffectWriteResult {
    const effect = this.store.getEffect(effectId);
    if (effect && options.expectedRevision !== undefined && effect.revision !== options.expectedRevision) {
      return { status: 'conflict', reason: `effect-revision-conflict:${effect.revision}`, effect };
    }
    if (effect && outcome === 'confirmed' && effect.status !== 'prepared') {
      const execution = this.store.getExecutionById(effect.executionId);
      if (!execution || !['running', 'verifying'].includes(execution.status)) return { status: 'invalid', reason: 'execution-not-live', effect };
      if (!effect.context || bodyContextKey(effect.context) !== bodyContextKey(this.context())) return { status: 'invalid', reason: 'effect-context-stale', effect };
      if (effect.intent?.kind === 'chat' && !chatDeliveryEvidence(evidence as ChatReceipt)) {
        return { status: 'invalid', reason: 'chat-delivery-unconfirmed', effect };
      }
    }
    if (effect?.intent?.kind === 'craft' && effect.status !== 'prepared') {
      const { preview, observation, ...proof } = (evidence ?? {}) as { preview?: WorldObservation; observation?: WorldObservation; commandId?: string };
      const baseline = effect.evidence?.baseline;
      const bridge = this.options.bridge;
      const confirming = outcome === 'confirmed';
      const grid = confirming && bridge && preview && craftSample(bridge, preview);
      const after = confirming && bridge && observation && craftSample(bridge, observation);
      const managed = this.effects.get(effectId);
      if (confirming && (effect.status !== 'may-have-dispatched' || managed?.status !== 'may-have-dispatched'
        || managed.revision !== effect.revision || options.expectedRevision !== effect.revision || !bridge || !baseline
        || !grid || !after || proof.commandId !== effectId || effect.evidence.commandId !== effectId
        || !isDeepStrictEqual(after, craftSample(bridge)) || !verifiedCraft(effect.intent.recipe, effectId, baseline, grid, after))) {
        return { status: 'invalid', reason: 'craft-observation-untrusted', effect };
      }
      evidence = { ...proof, commandId: effect.evidence?.commandId, baseline, ...(confirming ? { preview: grid, observation: after } : {}) };
    }
    if (effect && isWorldWrite(effect.intent) && effect.status !== 'prepared') {
      const { observation, ...proof } = (evidence ?? {}) as { observation?: WorldObservation; commandId?: string; collected?: number };
      // Cleanup must not touch a disconnected bridge or require a fresh sample.
      const after = outcome === 'confirmed' && this.options.bridge ? sample(this.options.bridge, effect.intent, observation) : undefined;
      const before = effect.evidence?.baseline as Sample | undefined;
      // Durable evidence is for audit. It cannot recreate in-process authority after restart.
      const managed = this.effects.get(effectId);
      if (outcome === 'confirmed' && (effect.status !== 'may-have-dispatched' || options.expectedRevision === undefined
        || managed?.status !== 'may-have-dispatched' || managed.revision !== effect.revision
        || !before || !after || !proof.commandId || proof.commandId !== effect.evidence.commandId
        || (!after.planar && after.lastCommandId !== proof.commandId)
        || !verified(effect.intent, before, after, proof.collected))) {
        return { status: 'invalid', reason: 'effect-observation-untrusted', effect };
      }
      evidence = { ...proof, commandId: effect.evidence?.commandId, baseline: before, observation: after };
    }
    const result = this.coordinator.settle(effectId, outcome, evidence, options);
    if (result.status === 'applied') this.sync(effectId);
    return result;
  }

  /**
   * Settle every effect belonging to one logical action with the same outcome.
   * Used when a skill ends without the gateway having settled each per-dig effect
   * individually (for example an early abort): the effects stay `prepared` or move
   * to `ambiguous`, never to `confirmed` unless the outcome is explicitly confirmed.
   */
  settleLogicalAction(logicalActionId: string, outcome: EffectOutcome, evidence: unknown): EffectWriteResult[] {
    return [...this.effects.values()]
      .filter(effect => effect.logicalActionId === logicalActionId)
      .map(effect => this.settleEffect(effect.effectId, outcome, evidence));
  }

  /** The managed effects for one logical action, ordered by ordinal. */
  effectsFor(logicalActionId: string): ManagedEffect[] {
    return [...this.effects.values()].filter(effect => effect.logicalActionId === logicalActionId).sort((left, right) => left.actionOrdinal - right.actionOrdinal);
  }

  /** Release the in-memory run index after the router finishes; durable records remain. */
  forget(effects: readonly ManagedEffect[]): void {
    for (const effect of effects) this.effects.delete(effect.effectId);
  }

  /** Current durable status of a managed effect. */
  status(effectId: string): string | undefined {
    return this.store.getEffect(effectId)?.status;
  }

  /** Effective status if an outcome were applied to the current status (no write). */
  projectedStatus(effectId: string, outcome: EffectOutcome): string {
    return statusForOutcome(outcome, this.store.getEffect(effectId)?.status);
  }

  private sync(effectId: string) {
    const effect = this.store.getEffect(effectId);
    const managed = this.effects.get(effectId);
    if (effect && managed) {
      managed.status = String(effect.status);
      managed.revision = Number(effect.revision ?? managed.revision);
    }
  }
}

/**
 * Whether a gateway-managed effect set may be reported as a successful skill
 * result: exactly one effect, explicitly confirmed. This is the ActionGateway's
 * own assertion of the "unknown effect never reported as success" invariant.
 */
export function gatewayReportedSuccess(effects: ManagedEffect[], confirmed: boolean): boolean {
  return confirmed && effects.length > 0 && effects.every(effect => effect.status === 'confirmed');
}

type WorldIntent = { kind: 'place' | 'dig' | 'interact' | 'attack'; x?: number; y?: number; z?: number; block?: string; entityId?: number };
function isWorldWrite(intent: unknown): intent is WorldIntent {
  return ['place', 'dig', 'interact', 'attack'].includes((intent as WorldIntent)?.kind);
}
function advances(a?: string, b?: string): boolean {
  const left = observationSequence(a), right = observationSequence(b);
  return left !== undefined && right !== undefined && right > left;
}
function matches(intent: WorldIntent, pos?: { x: number; y: number; z: number }) {
  return !!pos && pos.x === intent.x && pos.y === intent.y && pos.z === intent.z;
}

/** Persist only the target projection, not an entire cell map or a transferable grant. */
type Sample = NonNullable<ReturnType<typeof sample>>;
import { minecraftInventory } from '../adapters/minecraft/candidate.js';
import { expectedDrop } from '../adapters/minecraft/harvest.js';
import { quantity } from '../adapters/minecraft/inventory.js';
function sample(bridge: ClientBridgeCapabilities, intent: WorldIntent, frame?: WorldObservation) {
  const body = getAttachedBodyAdapter(bridge);
  if (!body) {
    if (!(bridge instanceof FakeClientBridge) || intent.z !== undefined || intent.x === undefined || intent.y === undefined) return;
    const snapshot = bridge.snapshot();
    const field = snapshot.fields.cells;
    const inventory = planarInventory(snapshot, bridge.context);
    if (inventory === undefined || field?.available !== true || field.freshness !== 'current' || field.source !== 'simulated') return;
    return { planar: true as const, context: snapshot.context, revision: snapshot.revision, inventory,
      cell: snapshot.cells[`${intent.x},${intent.y}`], block: bridge.blockType(intent.x, intent.y) };
  }
  if (!frame || frame.gap !== false || !currentBodyObservation(frame, body, bridge.context)) return;
  const target = frame.cells.get(`${intent.x},${intent.y},${intent.z}`);
  if (intent.kind !== 'attack' && !matches(intent, target?.pos)) return;
  const inventory = observationInventory(frame);
  const slots = minecraftInventory(frame), item = expectedDrop(intent.block);
  if (slots && (!item || intent.kind !== 'dig')) return;
  return { planar: false as const, context: frame.context, revision: frame.revision, observedAt: frame.observedAt,
    ...(slots && item ? { drop: { item, count: quantity(slots,item) } } : {}),
    bindingGeneration: frame.bindingGeneration, lastCommandId: frame.lastCommandId, worldRevision: frame.worldRevision,
    inventory: inventory.status === 'complete' ? inventory.count : undefined,
    cell: target?.cell, block: target?.block, cellRevision: target?.revision,
    window: intent.kind === 'interact' ? frame.window : undefined, entity: intent.kind === 'attack' ? frame.entity : undefined };
}
function validStart(intent: WorldIntent, before: Sample) {
  if (observationSequence(before.revision) === undefined) return false;
  switch (intent.kind) {
    case 'attack': return !before.planar && before.entity?.entityId === intent.entityId
      && observationSequence(before.entity?.hitSequence) !== undefined && observationSequence(before.entity?.revision) !== undefined;
    case 'interact': return !before.planar && before.cell === 'blocked' && before.window?.open === false && observationSequence(before.window.revision) !== undefined;
    case 'place': case 'dig':
      if (!before.planar && (observationSequence(before.cellRevision) === undefined || observationSequence(before.worldRevision) === undefined)) return false;
      return intent.kind === 'place' ? before.cell === 'free' && !!intent.block
        : before.cell === 'blocked' && (!intent.block || before.block === intent.block);
  }
}
function verified(intent: WorldIntent, before: Sample, after: Sample, collected?: number) {
  if (!validStart(intent, before) || before.planar !== after.planar || !advances(before.revision, after.revision)
    || bodyContextKey(before.context) !== bodyContextKey(after.context)) return false;
  if (!before.planar && !after.planar) {
    if (before.bindingGeneration !== after.bindingGeneration || after.observedAt <= before.observedAt) return false;
    if (intent.kind === 'attack') return after.entity?.entityId === intent.entityId
      && advances(before.entity?.revision, after.entity?.revision) && advances(before.entity?.hitSequence, after.entity?.hitSequence);
    if (intent.kind === 'interact') return after.window?.open === true && matches(intent, after.window.pos)
      && advances(before.window?.revision, after.window.revision);
    if (!advances(before.worldRevision, after.worldRevision) || !advances(before.cellRevision, after.cellRevision)) return false;
    if (before.drop || after.drop) {
      if (!before.drop || !after.drop || collected !== 1 || before.drop.item !== after.drop.item
        || after.drop.count !== before.drop.count + 1 || after.inventory !== (before.inventory ?? NaN) + 1) return false;
    }
  }
  if (intent.kind === 'place') return after.cell === 'blocked' && after.block === intent.block;
  if (intent.kind !== 'dig' || after.cell !== 'free') return false;
  if (before.planar && !intent.block) return true; // dig_one makes no pickup claim.
  const count = before.planar ? 1 : collected;
  return count !== undefined && Number.isSafeInteger(count) && count > 0 && before.inventory !== undefined
    && after.inventory !== undefined && after.inventory - before.inventory >= count;
}
