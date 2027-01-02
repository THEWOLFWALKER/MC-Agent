import { z } from 'zod';
import type { CraftStack, InventoryRecipe } from '../motor/contracts.js';
import { boards, tableGrid, woods } from './board-stock.js';

// Local validation rules only. A rule is NOT evidence that the attached body
// has unlocked or can execute it. The observed workspace must also offer it.
type Rule = { inputs: readonly string[]; output: number; width: number; height: number };
const rules = new Map<string, Rule>(woods.map(wood => [`${wood}_planks`, {
  inputs: [`${wood}_log`, `${wood}_wood`, `stripped_${wood}_log`, `stripped_${wood}_wood`], output: 4, width: 1, height: 1,
}]));
rules.set('stick', { inputs: boards, output: 4, width: 1, height: 2 });
rules.set('crafting_table', { inputs: boards, output: 1, ...tableGrid });

/** Only homogeneous inputs supported by both the local rule and this display. */
export function matchingCraftInputs(offer: { target: string; width: number; height: number; count: number; inputs: readonly string[] }) {
  const rule = rules.get(offer.target);
  if (!rule || rule.width !== offer.width || rule.height !== offer.height || rule.output !== offer.count) return [];
  return rule.inputs.filter(item => offer.inputs.includes(item));
}

export const itemId = z.string().max(128).regex(/^[a-z][a-z0-9_]*$/);
export const craftGoal = z.object({ target: itemId.refine(id => rules.has(id)), ingredient: itemId.optional(), minimum: z.number().int().min(1).max(2304).optional() });
export const craftParameters = { type: 'object', required: ['target'], properties: {
  target: { type: 'string', description: 'Desired output item; one inventory craft per call.' },
  ingredient: { type: 'string', description: 'Optional specific material when multiple ingredients are possible.' },
  minimum: { type: 'integer', minimum: 1, maximum: 2304, description: 'Skip if this many outputs are already in storage.' },
} };
type Stock = { slots: readonly (CraftStack | null)[]; recipes: readonly string[] };
export function offeredTargets(stock?: Stock) {
  return [...new Set(stock?.recipes.filter(id => rules.has(id)))];
}
export function counts(sample: Stock) {
  const items = new Map<string, number>();
  for (const stack of sample.slots.slice(9, 45)) if (stack) items.set(stack.item, (items.get(stack.item) ?? 0) + stack.count);
  return items;
}
export function resolveCraft(goal: z.infer<typeof craftGoal>, stock: Stock) {
  const { target, ingredient, minimum } = goal;
  const rule = rules.get(target)!;
  const available = stock.recipes.includes(target);
  const items = counts(stock);
  const owned = items.get(target) ?? 0;
  const required = rule.width * rule.height;
  const candidates = rule.inputs.map(item => ({ ingredient: item, have: items.get(item) ?? 0, required }));
  const usable = candidates.filter(c => c.have >= required && (!ingredient || c.ingredient === ingredient));
  const error = minimum !== undefined && owned >= minimum ? 'stock-already-sufficient'
    : !available ? 'recipe-unavailable' : !usable.length ? 'craft-materials-missing'
    : usable.length > 1 ? 'craft-ingredient-ambiguous' : undefined;
  if (error) return { ok: false as const, error, result: { target, owned, available, candidates } };
  const recipe: InventoryRecipe = Object.freeze({ target, ingredient: usable[0]!.ingredient, ...(minimum === undefined ? {} : { minimum }) });
  return { ok: true as const, recipe, rule };
}

/** Match the shape anywhere in the 2x2 workspace; no click order or source slot is prescribed. */
export function matchesGrid(slots: Stock['slots'], recipe: InventoryRecipe, rule: Rule) {
  const result = slots[0];
  if (result?.item !== recipe.target || result.count !== rule.output) return false;
  const positions = slots.slice(1, 5).flatMap((stack, i) => stack ? [i] : []);
  if (positions.length !== rule.width * rule.height) return false;
  const columns = new Set(positions.map(i => i % 2));
  const rows = new Set(positions.map(i => Math.floor(i / 2)));
  return columns.size === rule.width && rows.size === rule.height && positions.every(i => {
    const stack = slots[i + 1];
    return stack?.item === recipe.ingredient && stack.count === 1;
  });
}
