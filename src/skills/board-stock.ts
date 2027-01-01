// Pure local rules shared with the web view. No recipe unlock or action authority.
export const woods = Object.freeze(['oak', 'birch', 'spruce', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']);
export const boards = Object.freeze(woods.map(wood => `${wood}_planks`));
export const tableGrid = Object.freeze({ width: 2, height: 2 });

const slots = ['head', 'chest', 'legs', 'feet', 'offhand'] as const;
type Stack = { item: string; count: number };

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Reflect.ownKeys(value).length === keys.length &&
    keys.every(key => {
      const d = Object.getOwnPropertyDescriptor(value, key);
      return d?.enumerable && 'value' in d;
    });
}

function stack(value: unknown, max: number): value is Stack {
  return exact(value, ['item', 'count']) && typeof value.item === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value.item) &&
    typeof value.count === 'number' && Number.isSafeInteger(value.count) && value.count >= 1 && value.count <= max;
}

/** Aggregate slots 5–45 minus all five equipment slots leaves only 9–44. */
export function boardStock(items: unknown, equipment: unknown): { item: string; have: number; missing: number }[] | undefined {
  if (!Array.isArray(items) || items.length > 41 || !exact(equipment, slots)) return;
  const remaining = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const row = Object.getOwnPropertyDescriptor(items, i)?.value;
    if (!stack(row, 41 * 64) || remaining.has(row.item)) return;
    remaining.set(row.item, row.count);
  }
  for (const slot of slots) {
    const row = equipment[slot];
    if (row === null) continue;
    if (!stack(row, 64)) return;
    const total = remaining.get(row.item);
    if (total === undefined || total < row.count) return;
    remaining.set(row.item, total - row.count);
  }
  let used = 0;
  for (const count of remaining.values()) used += Math.ceil(count / 64);
  if (used > 36) return;
  const required = tableGrid.width * tableGrid.height;
  return boards.flatMap(item => {
    const have = remaining.get(item);
    return have === undefined ? [] : [{ item, have, missing: Math.max(0, required - have) }];
  });
}
