import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ClientBridgeCapabilities } from '../bridge/capabilities.js';
import { bodyContextKey } from '../contracts/context.js';
import { currentBodyObservation, getAttachedBodyAdapter, observationInventory,
  type InventoryRecipe, type WorldObservation } from '../motor/contracts.js';
import { observationSequence, registeredObservationProducer } from '../motor/observation-authority.js';
import { bodyOperation } from './navigation.js';
import type { BeginSkillEffect, SkillContext, SkillResult } from './skills.js';

import { counts, craftGoal, itemId, matchesGrid, resolveCraft } from './inventory-recipes.js';

const stack = z.object({ item: itemId, count: z.number().int().min(1).max(64) }).strict().nullable();
const inventory = z.object({ origin: z.literal('observed'), revision: z.string(), windowId: z.literal(0), windowGeneration: z.string(),
  workspace: z.literal('inventory-2x2'), recipes: z.array(itemId).max(512), cursor: z.null(), slots: z.array(stack).length(46) }).strict();

/** No aggregate, synthetic, experimental gather or self-declared server fallback. */
export function craftSample(bridge: ClientBridgeCapabilities, frame?: WorldObservation) {
  try {
    const body = getAttachedBodyAdapter(bridge);
    if (!body?.capabilities.threeDimensional || body.capabilities.inventoryCraft !== true || !body.peek
      || typeof body.craftInventory !== 'function' || !registeredObservationProducer(body, 'simulated')) return;
    const value = frame ?? body.peek();
    if (value.gap !== false || !currentBodyObservation(value, body, bridge.context) || value.window?.open
      || observationSequence(value.revision) === undefined) return;
    const total = observationInventory(value);
    const parsed = inventory.safeParse(value.craftInventory);
    if (!parsed.success || observationSequence(parsed.data.windowGeneration) === undefined
      || observationSequence(parsed.data.revision) === undefined || total.status !== 'complete') return;
    const { slots, revision, recipes } = parsed.data;
    if (slots.slice(9).reduce((n, entry) => n + (entry?.count ?? 0), 0) !== total.count) return;
    return { context: bodyContextKey(value.context), binding: value.bindingGeneration, revision: value.revision,
      observedAt: value.observedAt, inventoryRevision: revision, windowGeneration: parsed.data.windowGeneration, recipes, slots, commandId: value.lastCommandId ?? null };
  } catch { return; }
}

type Sample = NonNullable<ReturnType<typeof craftSample>>;
function clean(sample: Sample) { return sample.slots.slice(0, 5).every(slot => slot === null); }
export function canCraft(recipe: unknown, before?: Sample): recipe is InventoryRecipe {
  const parsed = craftGoal.strict().safeParse(recipe);
  return !!before && clean(before) && parsed.success && !!parsed.data.ingredient && resolveCraft(parsed.data, before).ok;
}
function advances(before: Sample, after: Sample, commandId: string) {
  return before.context === after.context && before.binding === after.binding
    && before.windowGeneration === after.windowGeneration && after.commandId === commandId
    && after.observedAt > before.observedAt && BigInt(after.revision) > BigInt(before.revision)
    && BigInt(after.inventoryRevision) > BigInt(before.inventoryRevision);
}
function matchesDelta(before: Sample, after: Sample, recipe: InventoryRecipe, finished: boolean) {
  const resolution = resolveCraft(recipe, before);
  if (!resolution.ok) return false;
  const { ingredient: input, target } = recipe;
  const { width, height, output } = resolution.rule;
  const expected = counts(before);
  const left = expected.get(input)! - width * height;
  if (left) expected.set(input, left); else expected.delete(input);
  if (finished) expected.set(target, (expected.get(target) ?? 0) + output);
  return isDeepStrictEqual(counts(after), expected)
    && isDeepStrictEqual(before.slots.slice(5, 9), after.slots.slice(5, 9))
    && isDeepStrictEqual(before.slots[45], after.slots[45]);
}
export function verifiedPreview(recipe: unknown, commandId: string, before: Sample, preview: Sample) {
  if (!canCraft(recipe, before) || before.commandId === commandId || !advances(before, preview, commandId)) return false;
  const resolution = resolveCraft(recipe, before);
  return resolution.ok && preview.recipes.includes(recipe.target) && matchesGrid(preview.slots, recipe, resolution.rule)
    && matchesDelta(before, preview, recipe, false);
}
export function verifiedCraft(recipe: unknown, commandId: string, before: Sample, preview: Sample, after: Sample) {
  return canCraft(recipe, before) && verifiedPreview(recipe, commandId, before, preview)
    && advances(preview, after, commandId) && clean(after) && matchesDelta(before, after, recipe, true);
}

/** One composite write, never a sequence of independently retryable clicks. */
export async function craftInventorySkill(ctx: SkillContext, { recipe, commandId }: { recipe: InventoryRecipe; commandId: string }): Promise<SkillResult> {
  const body = getAttachedBodyAdapter(ctx.bridge);
  const clock = body?.clock ?? ctx.clock;
  const begin = ctx.beginEffect;
  if (!body?.craftInventory || !clock || !begin) return { ok: false, outcome: 'failed', reason: 'craft-unavailable' };
  const look = () => bodyOperation(clock, ctx.signal, 'observation', request => body.observe(request));
  let settle: ReturnType<BeginSkillEffect> | undefined;
  let preview: WorldObservation | undefined;
  let active = true;
  try {
    const baseline = await look();
    const before = baseline && craftSample(ctx.bridge, baseline);
    if (!before || !canCraft(recipe, before) || before.commandId === commandId || !isDeepStrictEqual(before, craftSample(ctx.bridge))) {
      return { ok: false, outcome: 'failed', reason: 'craft-baseline-untrusted' };
    }
    ctx.report({ stage: 'dispatch', completed: 0, total: 1 });
    await bodyOperation(clock, ctx.signal, 'craft-dispatch', request => {
      // Latch closed even if a non-cooperative adapter catches a gate failure.
      const guard = (check: () => void) => {
        if (!active) throw new Error('craft-revoked');
        active = false;
        if (request.signal?.aborted || clock.now() >= request.deadline! || ctx.watch?.()) throw new Error('craft-revoked');
        check();
        active = true;
      };
      return body.craftInventory!(recipe, { ...request, commandId,
        beforeDispatch: () => guard(() => {
          if (settle) throw new Error('craft-already-dispatched');
          settle = begin(undefined, { commandId, baseline });
        }),
        beforeTake: frame => guard(() => {
          const current = frame && craftSample(ctx.bridge, frame);
          if (!settle || preview || !current || !isDeepStrictEqual(current, craftSample(ctx.bridge))
            || !verifiedPreview(recipe, commandId, before, current)) throw new Error('craft-preview-untrusted');
          preview = frame;
        }),
      });
    });
    if (!active || !settle || !preview) throw new Error('craft-unproven');
    active = false;
    ctx.report({ stage: 'verify', completed: 1, total: 1 });
    const observation = await look();
    settle('confirmed', { commandId, preview, observation });
    return { ok: true, outcome: 'confirmed', value: { commandId, recipe } };
  } catch (error) {
    return { ok: false, outcome: settle ? 'ambiguous' : 'failed', reason: error instanceof Error ? error.message : 'craft-unavailable' };
  } finally { active = false; }
}
