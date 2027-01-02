import type { StackList } from './inventory.js';
import { decodeHealth } from './player-vitals.js';

export type BagRead = Readonly<{ stamp: string; revision: string; slots: StackList } &
  ({ kind: 'normal' } | { kind: 'injured'; remainingMs: number })>;
type Bot = { health: number; food: number; foodSaturation: number;
  entity?: { id: number; position: { x: number; y: number; z: number };
    onGround: boolean; isInWater?: boolean; isInLava?: boolean } };

// This is not a WorldObservation and cannot satisfy the ordinary readiness gate.
export class BagContinuity {
  private generation = 1n;
  private dead = false;
  private normalOnly = false;
  private issued = false;
  // A process-local identity for this reader and injury generation, not a
  // credential. No deadline, position or inventory survives natural expiry.
  private injuryRead?: symbol;
  private last = -Infinity;
  private entity?: Bot['entity'];
  private anchor?: string;
  private baseline = false;
  private wire?: NonNullable<ReturnType<typeof decodeHealth>> & { at: number };

  constructor(private readonly id: number, private readonly bot: Bot) {}

  revoke() {
    this.injuryRead = undefined;
    if (!this.dead) this.generation++;
    this.dead = true;
    this.wire = undefined;
    return undefined;
  }

  // Never re-arm injury access in this session. Even a restored mirror with the
  // same slots cannot validate a response issued before this transition.
  private retireInjury(expired = false) {
    if (!expired) this.injuryRead = undefined;
    if (!this.normalOnly || this.issued) this.generation++;
    this.normalOnly = true;
    this.issued = false;
    this.anchor = undefined;
    this.wire = undefined;
    return undefined;
  }

  private check(now: number, lastWire: number) {
    const entity = this.bot.entity;
    if (this.dead || (this.entity && (entity !== this.entity || entity?.id !== this.id)) ||
        (this.issued && this.bot.health <= 0)) return this.revoke();
    if (!Number.isFinite(now) || now < 0 || now < this.last ||
        ((this.anchor || this.injuryRead) && (now < lastWire || now > lastWire + 2000))) this.retireInjury();
    this.last = now;
    const due = this.wire?.health === 19 && this.wire.at + 10_000 - now < 1;
    if (!entity || entity.id !== this.id) return due ? this.retireInjury() : undefined;
    this.entity = entity;
    const { x,y,z } = entity.position;
    if (![x,y,z].every(Number.isFinite)) return this.anchor || this.injuryRead || due ? this.retireInjury() : undefined;
    const cell = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    if ((this.anchor && this.anchor !== cell) || ((this.anchor || this.injuryRead) &&
        (entity.onGround !== true || entity.isInWater || entity.isInLava))) this.retireInjury();
    if (due) {
      this.retireInjury(!!this.injuryRead && this.mirrorMatches());
    }
    if (this.expired()) {
      const { health, food, foodSaturation } = this.bot;
      if (decodeHealth({ health, food, foodSaturation })?.health !== 19) this.injuryRead = undefined;
    }
    return cell;
  }

  packet(name: string, data: unknown, now: number, lastWire: number) {
    try {
      const cell = this.check(now, lastWire);
      if (this.dead) return;
      // The previous update's named listener has run by the next packet. Do not
      // compare the new update to a mirror which may not have applied it yet.
      if (this.anchor && name !== 'update_health' && !this.matches(now)) this.retireInjury();
      if (name === 'window_items') this.baseline = true;
      if (name === 'update_health' || name === 'window_items' || name === 'set_slot') {
        this.injuryRead = undefined;
        this.generation++;
      }
      if (name === 'update_health') {
        const health = data && typeof data === 'object' && Object.getOwnPropertyDescriptor(data, 'health')?.value;
        if (typeof health === 'number' && health <= 0) return this.revoke();
        if (this.normalOnly) return;
        const decoded = decodeHealth(data);
        if (!cell || !decoded) return this.retireInjury();
        // A mirror inconsistent with BOTH adjacent updates is a contradiction
        // regardless of listener order. Do not infer unobserved transitions.
        if (this.anchor && this.wire && !this.matches(now) && (this.bot.health !== decoded.health ||
          this.bot.food !== decoded.food || this.bot.foodSaturation !== decoded.saturation)) return this.retireInjury();
        this.wire = { ...decoded, at: now };
      }
    } catch { this.revoke(); }
  }

  // Readiness polling may retire a broken continuity chain, never establish one.
  observe(now: number, lastWire: number, baseReady: boolean) {
    if (this.dead || !this.issued) return;
    try {
      const cell = this.check(now, lastWire);
      if (!this.dead && (!baseReady || !cell || !this.matches(now))) {
        this.retireInjury(baseReady && !!cell && this.expired());
      }
    }
    catch { this.revoke(); }
  }

  private matches(now: number) {
    return this.mirrorMatches() && (!this.wire || this.wire.health === 20 || now <= this.wire.at + 10_000);
  }

  private mirrorMatches() {
    const { health, food, foodSaturation } = this.bot, wire = this.wire;
    if (!Number.isInteger(food) || food < 12 || food > 20) return false;
    if (!wire) return health === 20;
    return health === wire.health && food === wire.food && foodSaturation === wire.saturation;
  }

  read(clock: () => number, lastWire: number, revision: string, slots: StackList | undefined,
    normal: boolean, injuryGate: () => boolean): BagRead | undefined {
    try {
      const now = clock();
      const cell = this.check(now, lastWire);
      if (this.dead || !this.baseline || !slots || !this.entity) return this.revoke();
      if (normal && this.bot.health === 20) {
        this.injuryRead = undefined;
        if (!cell || !this.matches(now)) this.retireInjury();
        if (!this.normalOnly) this.anchor ??= cell;
      } else if (this.normalOnly || !this.anchor || !this.matches(now) || this.bot.health !== 19 || !injuryGate()) {
        return this.retireInjury(this.expired() && injuryGate());
      }
      if (this.normalOnly && !this.issued) this.generation++;
      this.issued = true;
      const stamp = String(this.generation);
      if (normal) return Object.freeze({ kind: 'normal', stamp, revision, slots });
      const finished = clock();
      if (!this.check(finished, lastWire) || !this.wire || !this.matches(finished)) return this.retireInjury();
      const remainingMs = Math.floor(this.wire.at + 10_000 - finished);
      if (remainingMs < 1 || remainingMs > 10_000) return this.retireInjury();
      this.injuryRead ??= Symbol();
      return Object.freeze({ kind: 'injured', remainingMs, stamp, revision, slots });
    } catch { return this.revoke(); }
  }

  private expired() { return this.normalOnly && !!this.injuryRead && !this.dead; }

  injuryReceipt(expired: boolean) {
    return !this.dead && this.normalOnly === expired ? this.injuryRead : undefined;
  }
}
