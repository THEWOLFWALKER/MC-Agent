import type { StackList } from '../adapters/minecraft/inventory.js';
import { observationSequence } from '../motor/observation-authority.js';

type Item = { item: string; count: number };
type Equipment = Record<'head' | 'chest' | 'legs' | 'feet' | 'offhand', Item | null>;
const positions = new Map<number, keyof Equipment>([[5, 'head'], [6, 'chest'], [7, 'legs'], [8, 'feet'], [45, 'offhand']]);

export type InventoryView =
  | { state: 'unknown' }
  | { state: 'complete'; revision: string; scope: 'player-5-45'; items: Item[]; equipment?: Equipment;
      vitals?: { health: 20; food: number };
      /** Positive local mirror entries, not an exhaustive server effect list. */
      effectCount?: number };

/** A partial or corrupt list cannot substantiate either complete holdings or an empty inventory. */
export function projectInventoryView(revision: string, total: number | undefined, slots: StackList | undefined, includeEquipment = false): InventoryView {
  if (observationSequence(revision) === undefined || !Number.isSafeInteger(total)
    || !Array.isArray(slots) || slots.length > 41 || (includeEquipment && !Object.isFrozen(slots))) return { state: 'unknown' };
  // The complete sample is a sparse list of occupied player slots. Never
  // publish its absent positions as empty until every stack and the sum agree.
  const equipment: Equipment | undefined = includeEquipment
    ? { head: null, chest: null, legs: null, feet: null, offhand: null } : undefined;
  const seen = new Set<number>();
  const totals = new Map<string, number>();
  let sum = 0;
  for (let index = 0; index < slots.length; index++) {
    // Freezing alone doesn't make an accessor a sampled value. Inspect only
    // the three public data fields and never enumerate private components.
    const stack = equipment ? Object.getOwnPropertyDescriptor(slots, index)?.value : slots[index];
    if (!stack || (equipment && (!Object.isFrozen(stack) || ['slot', 'item', 'count'].some(key =>
      Object.getOwnPropertyDescriptor(stack, key)?.value === undefined)))) return { state: 'unknown' };
    const { slot, item, count } = stack;
    if (!Number.isInteger(slot) || slot < 5 || slot > 45 || seen.has(slot)
      || typeof item !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(item)
      || !Number.isInteger(count) || count < 1 || count > 64) return { state: 'unknown' };
    seen.add(slot);
    const position = equipment && positions.get(slot);
    if (equipment && position) equipment[position] = { item, count };
    totals.set(item, (totals.get(item) ?? 0) + count);
    sum += count;
  }
  if (sum !== total) return { state: 'unknown' };
  const items = [...totals.keys()].sort().map(item => ({ item, count: totals.get(item)! }));
  return { state: 'complete', revision, scope: 'player-5-45', items, ...(equipment && { equipment }) };
}
