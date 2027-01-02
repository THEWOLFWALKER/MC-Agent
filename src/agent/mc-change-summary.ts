import { createHash } from 'node:crypto';
import type { WorldObservation } from '../motor/contracts.js';
import { observationInventory } from '../motor/contracts.js';
import { observationSequence } from '../motor/observation-authority.js';
import { SkillIdSchema, SkillLifecycleStateSchema } from '../skills/registry.js';

/**
 * MC-specific, bounded goal-relevant change summary for the model context.
 *
 * The caller must have validated the frame against the actual attached producer (producer
 * stamp, active binding, age, clock, canonical sequence). This module never authenticates a
 * shallow copy by trusting its fields: `trusted` is set only after that check.
 *
 * Strict rules:
 *  - only a strict forward sequence produces deltas; same sequence can be re-read, but a
 *    different payload at the same sequence is rejected as non-successor;
 *  - a cell withdrawn from coverage becomes `unknown` (pending observation), never air/free;
 *  - `observed-free` requires both frames to have covered the cell and the current frame to say free;
 *  - no raw account/scope/epoch or durable reason strings leave this module; epochs are hashed aliases,
 *    execution ids are opaque aliases, and status/detail values are bounded enums;
 *  - baseline, pending delivery, and dedupe are partitioned per session/goal/revision/epoch;
 *  - items are marked delivered only after they are actually packed into the returned summary;
 *    truncated items stay pending for the next read;
 *  - the final object is measured as one JSON UTF-8 string and always obeys the hard byte cap.
 *  - no authorization is granted by this summary; the ordinary tools/admission/effect barriers remain.
 */

export type McChangeKind =
  | 'obstacle-inserted'
  | 'cell-observed-free'
  | 'cell-pending-observation'
  | 'inventory-not-increased'
  | 'inventory-increased'
  | 'inventory-unavailable'
  | 'material-changed'
  | 'connection-unavailable'
  | 'observation-stale'
  | 'observation-gap'
  | 'observation-untrusted'
  | 'observation-not-successor'
  | 'binding-epoch-changed'
  | 'execution-feedback';

/** One sanitized per-item holding from a trusted frame. `item` is a bounded MC item id. */
export type MaterialStack = Readonly<{ item: string; count: number }>;

/** Current, trusted per-item holdings; `unknown` is never collapsed to an empty list. */
export type MaterialHoldings =
  | { readonly state: 'complete'; readonly items: readonly MaterialStack[] }
  | { readonly state: 'unknown'; readonly reason: string };

const ITEM_ID = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_MATERIAL_ITEMS = 16;

/** A slot list as carried by the candidate projection or a validated craft window. */
export type MaterialSourceStack = Readonly<{ item?: unknown; count?: unknown }>;

/**
 * Reduce arbitrarily-shaped, possibly untrusted slot data to a bounded, sorted per-item list.
 * Only well-formed MC item ids and positive safe integer counts survive; anything else is
 * dropped rather than reported as zero. Duplicate ids are summed. Deterministic (sorted by id).
 */
export function sanitizeMaterials(source: readonly MaterialSourceStack[] | undefined, limit = MAX_MATERIAL_ITEMS): MaterialStack[] {
  if (!source || !Array.isArray(source)) return [];
  return aggregateMaterials(source, limit).items;
}

// A display prefix may skip a malformed slot. A snapshot used to infer absence may not.
function aggregateMaterials(source: readonly (MaterialSourceStack | null)[], limit: number, playerWindow = false) {
  const totals = new Map<string, number>();
  let complete = true;
  let sum = 0;
  for (const [index, stack] of source.entries()) {
    if (playerWindow && stack === null) continue;
    const item = stack?.item, count = stack?.count;
    if (typeof item !== 'string' || !ITEM_ID.test(item) || typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) {
      complete = false;
      continue;
    }
    // Holdings cover player slots 5–45, not just the craft skill's 9–45.
    // An equipment-excluding total must fail reconciliation below. A populated
    // recipe result/grid (0–4) is not a settled window, even if totals match.
    if (playerWindow && (index < 5 || count > 64)) {
      complete = false;
      continue;
    }
    sum += count;
    totals.set(item, (totals.get(item) ?? 0) + count);
  }
  const items = [...totals.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .slice(0, Math.max(1, limit))
    .map(([item, count]) => Object.freeze({ item, count }));
  return { items, sum, complete: complete && Number.isSafeInteger(sum) && items.length === totals.size };
}

// Also bound snapshots supplied directly to the tracker.
function boundedHoldings(items: readonly MaterialStack[]): MaterialHoldings {
  return items.length > MAX_MATERIAL_ITEMS
    ? { state: 'unknown', reason: 'materials-unavailable' }
    : { state: 'complete', items: items.slice() };
}

/**
 * Derive the current frame's per-item holdings. The candidate path is authoritative:
 * `src/adapters/minecraft/candidate.ts#minecraftInventory(frame)` returns the WeakMap-backed slot
 * list for a real 26.x session, and is tried first. When it is absent the caller may still have a
 * validated in-frame craft window (`craftInventory`, offline fixtures/craft skills); that is only
 * used if its origin is `observed`, it is the player window (0), and its slot counts reconcile with
 * the same frame's trusted inventory total. Anything else is `unknown`, never an empty/zero list.
 */
export function deriveMaterialHoldings(
  candidateSlots: readonly MaterialSourceStack[] | undefined,
  frame: WorldObservation | undefined,
): MaterialHoldings {
  if (!frame || frame.freshness !== 'current' || frame.gap) return { state: 'unknown', reason: 'observation-untrusted' };
  const total = observationInventory(frame);
  if (total.status !== 'complete') return { state: 'unknown', reason: `inventory-${total.reason}` };
  let slots: readonly (MaterialSourceStack | null)[] | undefined = candidateSlots;
  if (slots === undefined) {
    const craft = frame.craftInventory;
    if (frame.source !== 'simulated' || frame.window?.open || craft?.origin !== 'observed'
      || craft.windowId !== 0 || craft.workspace !== 'inventory-2x2' || craft.cursor !== null || craft.slots?.length !== 46
      || observationSequence(craft.windowGeneration) === undefined || observationSequence(craft.revision) === undefined) {
      return { state: 'unknown', reason: 'materials-unavailable' };
    }
    slots = craft.slots;
  }
  if (!Array.isArray(slots)) return { state: 'unknown', reason: 'materials-unavailable' };
  const holdings = aggregateMaterials(slots, MAX_MATERIAL_ITEMS, candidateSlots === undefined);
  if (!holdings.complete) return { state: 'unknown', reason: 'materials-unavailable' };
  if (holdings.sum !== total.count) return { state: 'unknown', reason: 'materials-total-mismatch' };
  return { state: 'complete', items: holdings.items };
}

export type McActionFeedback = {
  readonly executionId: string;
  readonly skillId: string;
  readonly status: string;
  readonly outcome?: string;
  readonly effects?: ReadonlyArray<{ readonly status: string; readonly target?: { x: number; y: number; z?: number } }>;
};

export type McChangeItem = {
  readonly kind: McChangeKind;
  readonly source: string;
  readonly epoch: string;
  readonly freshness: string;
  readonly goalRelevant: boolean;
  readonly detail?: string;
  readonly cell?: string;
  readonly from?: string;
  readonly to?: string;
  readonly revisions?: string;
  readonly count?: number;
  readonly previousCount?: number;
  readonly item?: string;
  readonly executionId?: string;
  readonly skillId?: string;
  readonly status?: string;
  /** Inventory/action correlation has no trustworthy dispatch/frame ordering. */
  readonly causality?: 'unconfirmed';
};

export type McChangeSummary = {
  readonly version: 1;
  readonly goalId: string | null;
  readonly observationState: 'unknown' | 'observed-empty' | 'observed-changes';
  readonly baseline: 'none' | 'previous' | 'untrusted';
  readonly source: string;
  readonly epoch: string;
  readonly freshness: string;
  readonly gap: boolean;
  readonly revision: string | null;
  /** Current, trusted per-item holdings from this frame. Absent only in the extreme byte-cap
   *  fallback, where its absence (never an empty list) means unknown holdings. */
  readonly materials?: MaterialHoldings;
  readonly items: readonly McChangeItem[];
  readonly omittedDuplicates: number;
  readonly actionHistory?: 'incomplete' | 'revision-unknown';
  readonly truncated: boolean;
  readonly pointQuery: 'get_state';
  readonly notice: string;
};

export type McChangeInput = {
  readonly observation?: WorldObservation;
  readonly available: boolean;
  /** True only when the caller validated the actual producer stamp/binding/age/sequence. */
  readonly trusted?: boolean;
  readonly sequence?: string;
  /** Isolation key: session identity + goal id + goal revision + epoch alias. */
  readonly scopeKey?: string;
  readonly goalId?: string;
  readonly actions?: readonly McActionFeedback[];
  readonly actionHistory?: McChangeSummary['actionHistory'];
  /**
   * Current, trusted per-item holdings for THIS frame, already sanitized by the caller from the
   * authoritative projection (candidate WeakMap) or a validated craft window. Omitted means the
   * caller had no trustworthy item detail: the summary then reports unknown, never an empty list.
   */
  readonly materials?: MaterialHoldings;
  readonly maxItems?: number;
  readonly maxBytes?: number;
};

export type McChangePreview = {
  readonly summary: McChangeSummary;
  /** Host-local, one-shot confirmation of the exact entries packed by this preview. */
  readonly confirmDelivery: () => void;
};

export const MC_CHANGE_MAX_ITEMS = 8;
export const MC_CHANGE_MAX_BYTES = 2048;
const NEARBY_RADIUS = 2;
const MAX_COMPARED_CELLS = 96;
const MAX_PARTITIONS = 16;
const MAX_PENDING = 64;
const MAX_DELIVERED = 128;

const SAFE_STATUS = new Set([...SkillLifecycleStateSchema.options, 'prepared', 'may-have-dispatched', 'confirmed', 'partial', 'ambiguous', 'unknown']);
const SAFE_SKILL = new Set<string>(SkillIdSchema.options);
const SAFE_OUTCOME = new Set(['confirmed', 'partial', 'ambiguous', 'failed', 'canceled', 'unknown']);

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function alias(prefix: string, value: string): string {
  return prefix + digest(value).slice(0, 12);
}

function rawEpoch(observation: WorldObservation): string {
  const context = observation.context;
  return [context.serverProfileId, context.accountId ?? '', context.worldGenerationId ?? '', context.dimension,
    context.connectionEpoch, context.bodyEpoch].join('|');
}

/** Non-leaking, bounded epoch alias; raw server/account/world ids never leave this module. */
function epochAlias(observation: WorldObservation): string {
  return alias('ep_', rawEpoch(observation) + '|' + (observation.bindingGeneration ?? '') + '|' + observation.source);
}

function bindingOf(observation: WorldObservation): string {
  return `${rawEpoch(observation)}|${observation.bindingGeneration ?? ''}|${observation.source}|${observation.coordinateMapping}`;
}

function sequenceOf(observation: WorldObservation): bigint | undefined {
  return observationSequence(observation.revision);
}

/** Canonical frame digest used only to distinguish a same-sequence re-read from a payload change. */
function frameDigest(observation: WorldObservation): string {
  const cells = [...observation.cells.entries()]
    .map(([key, cell]) => [key, cell.cell, cell.revision, cell.block ?? ''] as const)
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return digest(JSON.stringify({
    context: observation.context, revision: observation.revision, worldRevision: observation.worldRevision,
    observedAt: observation.observedAt, pose: observation.pose, cells,
    inventory: observation.inventoryEvidence, binding: observation.bindingGeneration,
    source: observation.source, freshness: observation.freshness, gap: observation.gap,
  }));
}

function inventoryOf(observation: WorldObservation): ReturnType<typeof observationInventory> | undefined {
  if (observation.freshness !== 'current' || observation.gap) return undefined;
  return observationInventory(observation);
}

function actionTargets(actions: readonly McActionFeedback[] | undefined): Set<string> {
  const keys = new Set<string>();
  for (const action of actions ?? []) {
    for (const effect of action.effects ?? []) {
      const target = effect.target;
      if (!target || !Number.isInteger(target.x) || !Number.isInteger(target.y) || !Number.isInteger(target.z)) continue;
      keys.add(`${target.x},${target.y},${target.z}`);
    }
  }
  return keys;
}

function nearbyKeys(observation: WorldObservation): string[] {
  const floorX = Math.floor(observation.pose.x);
  const floorY = Math.floor(observation.pose.y);
  const floorZ = Math.floor(observation.pose.z);
  const interesting: string[] = [];
  for (const key of observation.cells.keys()) {
    const [x, y, z] = key.split(',').map(Number) as [number, number, number];
    if (![x, y, z].every(Number.isInteger)) continue;
    if (Math.max(Math.abs(x - floorX), Math.abs(y - floorY), Math.abs(z - floorZ)) > NEARBY_RADIUS) continue;
    interesting.push(key);
  }
  return interesting.sort();
}

function cellLabel(cell: { cell: string; block?: string } | undefined): string {
  return cell ? (cell.block ? `${cell.cell}:${cell.block}` : cell.cell) : 'withdrawn';
}

function safeStatus(value: string): string {
  return SAFE_STATUS.has(value) ? value : 'unknown';
}
function safeOutcome(value: string | undefined): string | undefined {
  return value !== undefined && SAFE_OUTCOME.has(value) ? value : value === undefined ? undefined : 'unknown';
}
function safeSkill(value: string): string {
  return SAFE_SKILL.has(value) ? value : 'unknown';
}
function safeAlias(prefix: string, value: string): string {
  return alias(prefix, value);
}

function stateItem(kind: McChangeKind, observation: WorldObservation | undefined, detail: string): McChangeItem {
  return {
    kind,
    source: observation?.source ?? 'unknown',
    epoch: observation ? epochAlias(observation) : '',
    freshness: observation?.freshness ?? 'unknown',
    goalRelevant: false,
    detail,
  };
}

/** Compare one known/covered cell pair. A withdrawn cell is unknown, not air. */
function compareCell(current: WorldObservation, previous: WorldObservation, key: string, goalRelevant: boolean): McChangeItem | undefined {
  const now = current.cells.get(key);
  const before = previous.cells.get(key);
  if (!now && !before) return undefined;
  if (!before && !now) return undefined;
  const from = before?.cell;
  const to = now ? now.cell : 'unknown';
  const seq = `${sequenceOf(previous) ?? '?'}->${sequenceOf(current) ?? '?'}`;
  const common = {
    source: current.source, epoch: epochAlias(current), freshness: current.freshness, goalRelevant,
    cell: key, from: from ?? 'absent', to, revisions: seq,
  } as const;
  if (!now) return { ...common, kind: 'cell-pending-observation', detail: 'cell-withdrawn' };
  if (from === 'free' && to === 'blocked') return { ...common, kind: 'obstacle-inserted', detail: `free->${cellLabel(now)}` };
  if (from === 'blocked' && to === 'free') return { ...common, kind: 'cell-observed-free', detail: 'blocked->free' };
  if (to === 'unknown') return { ...common, kind: 'cell-pending-observation', detail: `${from ?? 'absent'}->unknown` };
  return undefined;
}

type Partition = {
  baseline?: { observation: WorldObservation; sequence: bigint; digest: string; binding: string };
  /** Per-item holdings paired with `baseline`; only ever a complete, trusted snapshot. */
  materials?: readonly MaterialStack[];
  pending: Array<{ key: string; item: McChangeItem }>;
  delivered: Set<string>;
  deliveredOrder: string[];
};

export class McChangeTracker {
  private readonly partitions = new Map<string, Partition>();

  private partition(key: string): Partition {
    let part = this.partitions.get(key);
    if (!part) {
      part = { pending: [], delivered: new Set(), deliveredOrder: [] };
      this.partitions.set(key, part);
      if (this.partitions.size > MAX_PARTITIONS) this.partitions.delete(this.partitions.keys().next().value!);
    }
    return part;
  }

  preview(input: McChangeInput): McChangePreview {
    const maxItems = Math.min(Math.max(Math.trunc(input.maxItems ?? MC_CHANGE_MAX_ITEMS), 1), MC_CHANGE_MAX_ITEMS);
    const maxBytes = Math.min(Math.max(Math.trunc(input.maxBytes ?? MC_CHANGE_MAX_BYTES), 256), MC_CHANGE_MAX_BYTES);
    const part = this.partition(input.scopeKey ?? 'default');
    const observation = input.observation;
    const sequence = observation ? sequenceOf(observation) : undefined;
    const current = input.available && input.trusted === true && observation && sequence !== undefined
      && observation.freshness === 'current' && !observation.gap ? observation : undefined;
    // Per-item holdings are trusted only together with a current, producer-proven frame. Anything
    // else is explicitly unknown: never an empty list, never zero.
    const materials: MaterialHoldings = current && input.materials && input.materials.state === 'complete'
      ? boundedHoldings(input.materials.items)
      : { state: 'unknown', reason: current ? (input.materials?.state === 'unknown' ? input.materials.reason : 'materials-unavailable') : 'observation-untrusted' };
    const statusItems: McChangeItem[] = [];
    let omittedDuplicates = 0;
    let observationState: McChangeSummary['observationState'] = 'unknown';
    let baseline: McChangeSummary['baseline'] = part.baseline ? 'previous' : 'none';

    const enqueue = (item: McChangeItem, seqKey = '') => {
      const key = [item.kind, item.cell ?? '', item.item ?? '', item.revisions ?? '', item.from ?? '', item.to ?? '',
        item.count ?? '', item.previousCount ?? '', item.executionId ?? '', item.status ?? '', seqKey].join('|');
      if (part.delivered.has(key) || part.pending.some(pending => pending.key === key)) {
        omittedDuplicates += 1;
        return;
      }
      part.pending.push({ key, item });
      if (part.pending.length > MAX_PENDING) part.pending.shift();
    };

    if (!input.available) {
      statusItems.push(stateItem('connection-unavailable', undefined, 'observation-unavailable'));
    } else if (!observation) {
      statusItems.push(stateItem('connection-unavailable', undefined, 'no-observation-sample'));
    } else if (!current) {
      baseline = 'untrusted';
      if (observation.freshness === 'stale') statusItems.push(stateItem('observation-stale', observation, 'freshness=stale'));
      else if (observation.gap) statusItems.push(stateItem('observation-gap', observation, 'gap=true'));
      else if (input.trusted !== true) statusItems.push(stateItem('observation-untrusted', observation, 'producer-proof-missing'));
      else statusItems.push(stateItem('observation-not-successor', observation, 'sequence-untrusted'));
    } else {
      observationState = 'observed-empty';
      if (!part.baseline) {
        part.baseline = { observation: current, sequence: sequence!, digest: frameDigest(current), binding: bindingOf(current) };
        part.materials = materials.state === 'complete' ? materials.items : undefined;
      } else {
        const prior = part.baseline;
        const priorSequence = prior.sequence;
        const nextDigest = frameDigest(current);
        if (sequence! < priorSequence || (sequence! === priorSequence && nextDigest !== prior.digest)) {
          statusItems.push(stateItem('observation-not-successor', current, 'stale-or-replayed-sequence'));
          baseline = 'untrusted';
        } else if (sequence! === priorSequence) {
          // Same frame re-read: keep the existing baseline/pending, do not fabricate a delta.
        } else {
          const binding = bindingOf(current);
          if (binding !== prior.binding) {
            statusItems.push(stateItem('binding-epoch-changed', current, 'epoch-or-binding-changed'));
            part.pending = [];
            part.baseline = { observation: current, sequence: sequence!, digest: nextDigest, binding };
            // A new epoch/binding never inherits the old holdings: start fresh from this frame.
            part.materials = materials.state === 'complete' ? materials.items : undefined;
          } else {
            const targets = actionTargets(input.actions);
            const comparison = new Set<string>([...targets]);
            for (const key of [...nearbyKeys(prior.observation), ...nearbyKeys(current)]) {
              comparison.add(key);
              if (comparison.size >= MAX_COMPARED_CELLS) break;
            }
            for (const key of [...comparison].sort()) {
              const change = compareCell(current, prior.observation, key, targets.has(key));
              if (change) enqueue(change, `${priorSequence}->${sequence}`);
            }
            const before = inventoryOf(prior.observation);
            const after = inventoryOf(current);
            const dispatched = (input.actions ?? []).some(action => action.effects?.some(effect =>
              ['may-have-dispatched', 'confirmed', 'partial', 'ambiguous'].includes(effect.status)));
            if (after?.status === 'complete' && before?.status === 'complete') {
              if (after.count < before.count) {
                enqueue({
                  kind: 'inventory-not-increased', source: current.source, epoch: epochAlias(current), freshness: current.freshness,
                  goalRelevant: true, previousCount: before.count, count: after.count, detail: 'inventory-decreased',
                  causality: 'unconfirmed',
                }, `${priorSequence}->${sequence}`);
              } else if (dispatched && after.count === before.count) {
                enqueue({
                  kind: 'inventory-not-increased', source: current.source, epoch: epochAlias(current), freshness: current.freshness,
                  goalRelevant: true, previousCount: before.count, count: after.count,
                  detail: 'inventory-delta-unconfirmed', causality: 'unconfirmed',
                }, `${priorSequence}->${sequence}`);
              } else if (dispatched && after.count > before.count) {
                enqueue({
                  kind: 'inventory-increased', source: current.source, epoch: epochAlias(current), freshness: current.freshness,
                  goalRelevant: true, previousCount: before.count, count: after.count,
                  detail: 'inventory-delta-unconfirmed', causality: 'unconfirmed',
                }, `${priorSequence}->${sequence}`);
              }
            } else if (!after || after.status !== 'complete') {
              enqueue({
                kind: 'inventory-unavailable', source: current.source, epoch: epochAlias(current), freshness: current.freshness,
                goalRelevant: true, detail: `inventory-${after?.status ?? 'missing'}`,
              }, `${priorSequence}->${sequence}`);
            }
            const nextMaterials = materials.state === 'complete' ? materials.items : undefined;
            const priorMaterials = part.materials;
            if (nextMaterials && priorMaterials) {
              const known = new Map(priorMaterials.map((stack): [string, number] => [stack.item, stack.count]));
              for (const stack of nextMaterials) {
                const had = known.get(stack.item) ?? 0;
                if (stack.count === had) continue;
                enqueue({
                  kind: 'material-changed', source: current.source, epoch: epochAlias(current), freshness: current.freshness,
                  goalRelevant: dispatched || stack.count < had, item: stack.item, previousCount: had, count: stack.count,
                  detail: stack.count < had ? 'material-decreased' : 'material-increased',
                }, `${priorSequence}->${sequence}`);
              }
              const present = new Set(nextMaterials.map(stack => stack.item));
              for (const stack of priorMaterials) {
                if (present.has(stack.item)) continue;
                enqueue({
                  kind: 'material-changed', source: current.source, epoch: epochAlias(current), freshness: current.freshness,
                  goalRelevant: dispatched, item: stack.item, previousCount: stack.count, count: 0,
                  detail: 'material-decreased',
                }, `${priorSequence}->${sequence}`);
              }
            } else if (!nextMaterials) {
              // No trusted per-item detail this frame: the summary-level `materials.state` is
              // already "unknown". Do not enqueue a per-frame item (it would repeat every turn and
              // crowd goal-relevant events); material changes still surface once holdings return.
            }
            part.materials = nextMaterials;
            part.baseline = { observation: current, sequence: sequence!, digest: nextDigest, binding };
          }
        }
      }
      // These are current records, not a change log. Refresh even undelivered
      // entries so a superseded status cannot be packed beside its replacement.
      part.pending = part.pending.filter(entry => entry.item.kind !== 'execution-feedback');
      for (const action of (input.actions ?? []).slice(0, 3)) {
        const detail = (action.effects ?? []).slice(0, 4).map(effect => safeStatus(effect.status)).join(',') || 'no-effects';
        enqueue({
          kind: 'execution-feedback', source: current.source, epoch: epochAlias(current), freshness: current.freshness,
          goalRelevant: true, executionId: safeAlias('ex_', action.executionId), skillId: safeSkill(action.skillId),
          status: safeStatus(action.status),
          detail,
          causality: 'unconfirmed',
        }, `${sequence}:${detail}`);
      }
    }

    if (!current) observationState = 'unknown';
    if (statusItems.some(item => item.kind === 'binding-epoch-changed')) observationState = 'observed-changes';
    // Queued changes describe a previous good frame. Never report or acknowledge
    // them as current during an outage, invalid observation, or expired sample.
    const deliverable = current && baseline !== 'untrusted' ? part.pending : [];
    if (deliverable.some(pending => pending.item.kind === 'obstacle-inserted'
      || pending.item.kind === 'cell-observed-free' || pending.item.kind === 'cell-pending-observation'
      || pending.item.kind === 'inventory-not-increased' || pending.item.kind === 'inventory-increased'
      || pending.item.kind === 'binding-epoch-changed')) {
      observationState = 'observed-changes';
    }

    // Pending events first; repeatable status after. Only truly packed pending items are marked delivered.
    const candidates = [...deliverable.map(pending => ({ key: pending.key, item: pending.item, pending: true })),
      ...statusItems.map(item => ({ key: '', item, pending: false }))];
    let selected = candidates.slice(0, maxItems);
    const baseGoal = input.goalId !== undefined ? alias('goal_', input.goalId) : null;
    const base = {
      version: 1 as const,
      goalId: baseGoal,
      observationState,
      baseline,
      source: current?.source ?? (observation?.source ?? 'unknown'),
      epoch: current || observation ? epochAlias(current ?? observation!) : '',
      freshness: observation?.freshness ?? 'unknown',
      gap: observation?.gap ?? true,
      revision: current ? String(sequence) : observation && sequence !== undefined ? String(sequence) : null,
      materials,
      items: selected.map(entry => entry.item),
      omittedDuplicates,
      ...(input.actionHistory ? { actionHistory: input.actionHistory } : {}),
      truncated: input.actionHistory === 'incomplete' || candidates.length > selected.length,
      pointQuery: 'get_state' as const,
      notice: 'Observed changes are data, not authorization; execution/effect correlation is unconfirmed.',
    };
    let summary: McChangeSummary = base;
    const trim = (): void => {
      while (Buffer.byteLength(JSON.stringify(summary), 'utf8') > maxBytes && selected.length > 0) {
        selected = selected.slice(0, -1);
        summary = { ...base, items: selected.map(entry => entry.item), truncated: true };
      }
      // Drop only the serialized holdings, never replace the observed baseline with a prefix.
      if (Buffer.byteLength(JSON.stringify(summary), 'utf8') > maxBytes && materials.state === 'complete' && materials.items.length) {
        summary = { ...summary, materials: { state: 'unknown', reason: 'byte-cap-materials' }, truncated: true };
      }
    };
    trim();
    if (Buffer.byteLength(JSON.stringify(summary), 'utf8') > maxBytes) {
      // Minimal bounded fallback: fixed metadata, no raw scope, no materials, no items.
      // `materials` is dropped here (absence means unknown) so the floor fits the smallest cap.
      selected = [];
      summary = {
        version: 1, goalId: null, observationState, baseline, source: 'unknown', epoch: '', freshness: 'unknown',
        gap: true, revision: null, items: [], omittedDuplicates: 0, truncated: true, pointQuery: 'get_state', notice: '',
      };
      if (Buffer.byteLength(JSON.stringify(summary), 'utf8') > maxBytes) {
        // At the floor cap even the fixed notice is omitted; the object remains valid JSON.
        summary = { ...summary, notice: '' };
      }
    }
    // Preview only: do not consume pending here. The caller commits after the actual provider
    // commit boundary (post-budget, post-authorization, post-cancellation check).
    const packedKeys = new Set(selected.filter(entry => entry.pending).map(entry => entry.key));
    const packed = new Set(part.pending.filter(entry => packedKeys.has(entry.key)));
    const partitionKey = input.scopeKey ?? 'default';
    let confirmed = false;
    return Object.freeze({ summary, confirmDelivery: () => {
      if (confirmed) return;
      confirmed = true;
      // Do not recreate an evicted partition or acknowledge a replacement entry with the same key.
      if (!packed.size || this.partitions.get(partitionKey) !== part) return;
      part.pending = part.pending.filter(entry => {
        if (!packed.has(entry)) return true;
        part.delivered.add(entry.key);
        part.deliveredOrder.push(entry.key);
        if (part.deliveredOrder.length > MAX_DELIVERED) part.delivered.delete(part.deliveredOrder.shift()!);
        return false;
      });
    } });
  }

  /** Convenience for direct callers that already crossed their delivery boundary. */
  summarize(input: McChangeInput): McChangeSummary {
    const preview = this.preview(input);
    preview.confirmDelivery();
    return preview.summary;
  }
}

/** Frozen summary for callers with no observation session. */
export function unknownMcChangeSummary(goalId?: string): McChangeSummary {
  return new McChangeTracker().summarize({ available: false, ...(goalId !== undefined ? { goalId } : {}) });
}
