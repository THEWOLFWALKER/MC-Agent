import { quantity, singleGain, requireFact as check, type StackList } from './inventory.js';

type Point = { x: number; y: number; z: number };
export function aimDirection<T extends { norm(): number }>(delta: { unit(): T }): T { return delta.unit(); }
export function adjacentExposure(feet: Point, target: Point, clear: (via: Point) => boolean) {
  const dx = Math.abs(target.x-feet.x), dz = Math.abs(target.z-feet.z), dy = target.y-feet.y;
  if (dy < 0 || dy > 1) return false;
  if (dx+dz === 1) return true;
  return dy === 0 && dx === 1 && dz === 1 && (clear({ ...feet, x: target.x }) || clear({ ...feet, z: target.z }));
}
export function expectedDrop(block?: string) {
  if (block === 'grass_block' || block === 'dirt') return 'dirt';
  return block && /^[a-z_]+_log$/.test(block) ? block : undefined;
}
export function selectTarget<T extends { block: string; distance: number; reachable: boolean }>(
  cells: T[], block: string, inventory: StackList, minimum?: number,
) {
  const item = expectedDrop(block);
  if (!item || minimum !== undefined && quantity(inventory, item) >= minimum) return;
  return cells.filter(c => c.block === block && c.reachable && Number.isFinite(c.distance)).sort((a,b) => a.distance - b.distance)[0];
}
export function samePoint(a: Point, b: Point) { return a.x === b.x && a.y === b.y && a.z === b.z; }
/** Short-lived evidence interpreter, created only at the finish packet. No server authority is minted here. */
export class DropEvidence {
  private spawn?: number;
  private stack = false;
  private air = false;
  private collected = false;
  private updated = false;
  constructor(private readonly spot: Point, private readonly actor: number, private readonly itemId: number,
    private readonly item: string, private readonly before: StackList) {}
  accept(name: string, p: any, slots: StackList) {
    if (name === 'spawn_entity' && p.type === 71 && Math.hypot(p.x-this.spot.x,p.y-this.spot.y,p.z-this.spot.z) < 6) {
      check(this.spawn === undefined && Number.isSafeInteger(p.entityId)
        && samePoint({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, this.spot), 'competing-drop');
      this.spawn = p.entityId;
    }
    if (name === 'entity_metadata' && this.spawn !== undefined && p.entityId === this.spawn) {
      for (const m of p.metadata) if (m.key === 8) {
        check(m.type === 'item_stack' && m.value.itemId === this.itemId && m.value.itemCount === 1, 'unexpected-drop');
        this.stack = true;
      }
    }
    if (name === 'block_change' && samePoint(p.location, this.spot)) {
      check(p.type === 0, 'unexpected-block'); this.air = true;
    }
    if (name === 'collect' && (p.collectorEntityId === this.actor || p.collectedEntityId === this.spawn)) {
      check(!this.collected && this.stack && this.air && p.collectedEntityId === this.spawn
        && p.collectorEntityId === this.actor && p.pickupItemCount === 1, 'unexpected-collection');
      this.collected = true;
    }
    if (name === 'set_slot' && this.collected && slots.some(s => s.slot === p.slot && s.item === this.item)) {
      check(singleGain(this.before, slots, this.item), 'drop-count-mismatch'); this.updated = true;
    }
  }
  complete(slots: StackList) { return this.updated && singleGain(this.before, slots, this.item); }
}
