export type Stack = Readonly<{ slot: number; item: string; count: number }>;
type Item = { itemCount: number; itemId?: number };
export type StackList = readonly Stack[];
export function requireFact(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(`candidate-${reason}`);
}

/** The only mutation inputs are decoded inbound container packets, never the bot's prediction. */
export class PlayerInventory {
  #slots?: (Stack | undefined)[];
  #state = -1;
  constructor(private readonly name: (id: number) => string | undefined) {}
  #stack(slot: number, raw: Item): Stack | undefined {
    requireFact(Number.isInteger(raw?.itemCount) && raw.itemCount >= 0 && raw.itemCount <= 64, 'stack-count');
    if (!raw.itemCount) return;
    const item = this.name(raw.itemId!);
    requireFact(slot >= 5 && item && /^[a-z0-9_]+$/.test(item), 'unknown-stack');
    return Object.freeze({ slot, item, count: raw.itemCount });
  }
  reset(frame: { windowId: number; stateId: number; items: Item[]; carriedItem: Item }) {
    this.#slots = undefined;
    requireFact(frame.windowId === 0 && Array.isArray(frame.items) && frame.items.length === 46 && frame.carriedItem.itemCount === 0
      && Number.isInteger(frame.stateId) && frame.stateId >= 0, 'inventory-baseline');
    this.#state = frame.stateId;
    // Array.map skips holes. Only an explicit stack can establish an empty slot.
    this.#slots = Array.from({length:46}, (_, slot) => {
      requireFact(Object.hasOwn(frame.items, slot), 'inventory-baseline');
      return this.#stack(slot, frame.items[slot]);
    });
  }
  update(frame: { windowId: number; stateId: number; slot: number; item: Item }) {
    requireFact(this.#slots && frame.windowId === 0 && Number.isInteger(frame.slot) && frame.slot >= 0 && frame.slot <= 45
      && Number.isInteger(frame.stateId) && frame.stateId > this.#state, 'inventory-drift');
    this.#state = frame.stateId;
    this.#slots[frame.slot] = this.#stack(frame.slot, frame.item);
  }
  read(): StackList | undefined { return this.#slots && Object.freeze(this.#slots.filter((s): s is Stack => !!s)); }
}
export const quantity = (slots: StackList, item?: string) => slots.reduce((n, s) => n + (!item || s.item === item ? s.count : 0), 0);
export function singleGain(before: StackList, after: StackList, item: string) {
  const names = new Set([item, ...before.map(s => s.item), ...after.map(s => s.item)]);
  return [...names].every(name => quantity(after, name) - quantity(before, name) === Number(name === item));
}
