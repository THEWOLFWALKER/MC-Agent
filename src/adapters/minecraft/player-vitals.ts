type Mirror = { entity?: { id: number }; health: unknown; food: unknown; foodSaturation: unknown };
type Vitals = Readonly<{ health: 20; food: number }>;
type Evidence = { value: Vitals; saturation: number; at: number; observed: boolean };

export function decodeHealth(packet: unknown) {
  if (!packet || typeof packet !== 'object' || Object.getPrototypeOf(packet) !== Object.prototype ||
    Reflect.ownKeys(packet).length !== 3) return;
  function field(name: string) {
    const d = Object.getOwnPropertyDescriptor(packet, name);
    if (d?.enumerable && typeof d.value === 'number') return d.value as number;
  }
  const health = field('health'), food = field('food'), saturation = field('foodSaturation');
  if ((health !== 20 && health !== 19) || food === undefined || !Number.isInteger(food) || food < 12 || food > 20 ||
    saturation === undefined || !Number.isFinite(saturation) || Math.fround(saturation) !== saturation ||
    saturation < 0 || saturation > food) return;
  return { health, food, saturation } as const;
}

function decode(packet: unknown, at: number): Evidence | undefined {
  const update = decodeHealth(packet);
  if (update?.health !== 20) return;
  return { value: Object.freeze({ health: 20, food: update.food }), saturation: update.saturation, at, observed: false };
}

// One projection per identified PLAY login. A packet precedes its named mirror
// listener, so validate the mirror only on observation, never at packet arrival.
export class PlayerVitals {
  private entity?: Mirror['entity'];
  private evidence?: Evidence;
  private latest = -Infinity;
  private revoked = false;

  constructor(private readonly id: number, private readonly bot: Mirror) {}

  private valid(now: number) {
    if (this.revoked) return false;
    if (!Number.isFinite(now) || now < 0 || now < this.latest) {
      this.evidence = undefined;
      return false;
    }
    this.latest = now;
    const entity = this.bot.entity;
    if (this.entity && (entity !== this.entity || entity?.id !== this.id)) {
      this.revoked = true;
      this.evidence = undefined;
      return false;
    }
    if (!entity || entity.id !== this.id) return false;
    this.entity = entity;
    return true;
  }

  packet(name: string, data: unknown, now: number) {
    try {
      if (name === 'update_health') this.evidence = undefined;
      if (this.valid(now) && name === 'update_health') this.evidence = decode(data, now);
    } catch { this.evidence = undefined; }
  }

  // Status checks can retire a sampled fact but must not consume a pending
  // update before its named listener has populated the mirror.
  checkObserved(now: number) {
    if (this.evidence?.observed) this.read(now);
  }

  read(now: number): Vitals | undefined {
    try {
      const e = this.evidence;
      if (this.valid(now) && e && now <= e.at + 10_000 && this.bot.health === e.value.health &&
        this.bot.food === e.value.food && this.bot.foodSaturation === e.saturation) {
        e.observed = true;
        return e.value;
      }
    } catch { /* A missing or malformed mirror affects only the optional field. */ }
    this.evidence = undefined;
  }
}
