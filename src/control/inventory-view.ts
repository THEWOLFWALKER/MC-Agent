import type { StackList } from '../adapters/minecraft/inventory.js';
import { observationSequence } from '../motor/observation-authority.js';

export type InventoryView =
  | { state: 'unknown' }
  | { state: 'complete'; revision: string; scope: 'player-5-45'; items: { item: string; count: number }[] };

/** A partial or corrupt list cannot substantiate either complete holdings or an empty inventory. */
export function projectInventoryView(revision: string, total: number | undefined, slots: StackList | undefined): InventoryView {
  if (observationSequence(revision) === undefined || !Number.isSafeInteger(total)
    || !Array.isArray(slots) || slots.length > 41) return { state: 'unknown' };
  const seen = new Set<number>();
  const totals = new Map<string, number>();
  let sum = 0;
  for (const stack of slots) {
    if (!stack) return { state: 'unknown' };
    const { slot, item, count } = stack;
    if (!Number.isInteger(slot) || slot < 5 || slot > 45 || seen.has(slot)
      || typeof item !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(item)
      || !Number.isInteger(count) || count < 1 || count > 64) return { state: 'unknown' };
    seen.add(slot);
    totals.set(item, (totals.get(item) ?? 0) + count);
    sum += count;
  }
  if (sum !== total) return { state: 'unknown' };
  const items = [...totals.keys()].sort().map(item => ({ item, count: totals.get(item)! }));
  return { state: 'complete', revision, scope: 'player-5-45', items };
}
