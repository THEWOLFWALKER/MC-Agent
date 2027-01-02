import { z } from 'zod';
import type { CraftInventory, CraftStack } from '../../motor/contracts.js';
import { craftGoal, itemId, matchingCraftInputs, resolveCraft } from '../../skills/inventory-recipes.js';

type Slots = CraftInventory['slots'];
type Offer = Readonly<{ target: string; count: number; width: number; height: number; inputs: readonly string[] }>;
type MaterialGap = Readonly<{ target: string; output: number; ingredient: string; have: number; required: number; missing: number }>;
const gapLimit = 4;
export type CraftingWindowView = Readonly<
  | { status: 'observed'; stateId: number; inventory: Readonly<CraftInventory> }
  | { status: 'unknown'; reason: string; slots?: Slots; cursor?: CraftStack | null; stateId?: number }
>;

// minecraft-data 3.119.0, Java 26.1 / protocol 775. Slot and ItemStackTemplate
// use different wire order but the same decoded fields for nonempty stacks.
const id = z.number().int().min(0).max(0x7fffffff);
const stateId = z.number().int().min(0).max(32767);
const nonempty = z.object({ itemId: id, itemCount: z.number().int().min(1).max(64),
  addedComponentCount: z.literal(0), removedComponentCount: z.literal(0),
  components: z.tuple([]), removeComponents: z.tuple([]) }).strict();
const slot = z.union([z.object({ itemCount: z.literal(0) }).strict(), nonempty]);
// Locked 26.1 items.json: only the two verified non-material tools. This is
// not a general component decoder. Keep cursor and output templates unchanged.
const toolLife = new Map([['wooden_pickaxe', 59], ['stone_pickaxe', 131]]);
const wornTool = nonempty.extend({ itemCount: z.literal(1), addedComponentCount: z.literal(1),
  components: z.tuple([z.object({ type: z.literal('damage'), data: id }).strict()]) });
const inventorySlot = z.union([slot, wornTool]);
const full = z.object({ windowId: z.literal(0), stateId, items: z.array(inventorySlot).length(46), carriedItem: slot }).strict();
const delta = z.object({ windowId: z.literal(0), stateId, slot: z.number().int().min(0).max(45), item: inventorySlot }).strict();
const direct = z.object({ type: z.literal('item'), data: id });
const template = z.object({ type: z.literal('item_stack'), data: nonempty });
const key = z.string().max(256).regex(/^[a-z0-9_.-]+:[a-z0-9_./-]+$/);
const tagList = z.object({ tags: z.array(z.object({ tagType: key, tags: z.unknown() })) });
const itemTags = z.array(z.object({ tagName: key, entries: z.array(id).max(8192) })).max(8192);
const ingredient = z.union([direct, z.object({ type: z.literal('tag'), data: key }), z.object({ type: z.literal('composite'), data: z.array(direct).min(1).max(256) })]);
const display = z.object({ result: z.union([direct, template]), craftingStation: direct,
  ingredients: z.array(ingredient).min(1).max(4), width: id.optional(), height: id.optional() });
const entry = z.object({ recipe: z.object({ displayId: id, display: z.object({ type: z.string(), data: z.unknown() }),
  craftingRequirements: z.unknown() }) });
const requirements = z.array(z.union([z.object({ ids: z.array(id).min(1).max(256) }).strict(),
  z.object({ name: key }).strict()])).min(1).max(4);
const book = z.object({ replace: z.boolean(), entries: z.array(entry).max(8192) });
const removal = z.object({ recipeIds: z.array(id).max(8192) });
const dimensions = z.object({ width: id.min(1).max(3), height: id.min(1).max(3) });

/** One instance per connection. Feed initial configuration tags, then inbound PLAY in order,
 * never bot.inventory or locally predicted clicks. This projection grants no
 * observation provenance, command attribution, write authority or success. */
export class CraftingWindow {
  #generation = 0;
  #state = -1;
  #menu?: number;
  #slots?: Slots;
  #cursor?: CraftStack | null;
  #reason = 'missing-window-items';
  #tags = new Map<string, number[]>();
  #bookReason = 'recipe-book-unknown';
  // Disposition of the last replace packet, not proof the book is still fresh.
  #bookStatus: 'not-received' | 'rejected' | 'accepted' = 'not-received';
  #rejection?: 'slot-policy' | 'slot-shape' | 'cursor-shape' | 'packet-shape';
  #offers?: Map<number, Offer | undefined>;
  constructor(private readonly name: (id: number) => string | undefined) {}

  #item(n: number) {
    const item = itemId.parse(this.name(n));
    if (item === 'air') throw Error('invalid-item');
    return item;
  }
  #stack(raw: z.infer<typeof inventorySlot>, index = -1): CraftStack | null {
    if (!('itemId' in raw)) return null;
    const item = this.#item(raw.itemId);
    if (raw.addedComponentCount === 1) {
      const limit = toolLife.get(item);
      if (index < 9 || index > 44 || !limit || raw.components[0].data >= limit) throw Error('slot-policy');
    }
    return Object.freeze({ item, count: raw.itemCount });
  }
  #invalidate(reason: string) {
    this.#generation++;
    this.#slots = undefined;
    this.#cursor = undefined;
    this.#reason = reason;
  }

  #replaceTags(packet: unknown) {
    if (this.#offers || this.#bookReason !== 'recipe-book-unknown') this.#bookReason = 'recipe-book-needs-refresh';
    this.#offers = undefined;
    this.#tags.clear();
    const groups = tagList.parse(packet).tags.filter(group => group.tagType === 'minecraft:item');
    if (groups.length !== 1) return;
    const next = new Map<string, number[]>();
    for (const { tagName, entries } of itemTags.parse(groups[0]!.tags)) {
      if (next.has(tagName)) return;
      next.set(tagName, entries);
    }
    this.#tags = next;
  }

  // Unknown tags, components or unsupported displays cannot become offers by
  // matching their result names. ID sets must independently cover each input.
  #offer(recipe: z.infer<typeof entry>['recipe']): Offer | undefined {
    const { type, data } = recipe.display;
    if (type !== 'crafting_shaped' && type !== 'crafting_shapeless') return;
    const shaped = type === 'crafting_shaped';
    const { width, height } = shaped ? dimensions.parse(data) : { width: 1, height: 1 };
    if (width > 2 || height > 2) return;
    const { result } = display.pick({ result: true }).parse(data);
    const output = result.type === 'item' ? { itemId: result.data, itemCount: 1 } : result.data;
    const target = this.#item(output.itemId);
    if (!craftGoal.safeParse({ target }).success) return;
    const { ingredients, craftingStation } = display.parse(data);
    if (this.#item(craftingStation.data) !== 'crafting_table' || ingredients.length !== width * height) throw Error('unsupported-display');
    const sets = requirements.parse(recipe.craftingRequirements);
    if (sets.length !== ingredients.length) throw Error('incomplete-requirements');
    const options = ingredients.map(input => input.type === 'item' ? [input.data] : input.type === 'tag'
      ? this.#tags.get(input.data) ?? [] : input.data.map(i => i.data));
    const required = sets.map(set => 'ids' in set ? set.ids : this.#tags.get(set.name) ?? []);
    const inputs = options[0]!.filter(n => options.every(group => group.includes(n)) && required.every(group => group.includes(n)));
    if (!inputs.length) throw Error('unresolved-ingredients');
    const offer = { target, count: output.itemCount, width, height, inputs: inputs.map(n => this.#item(n)) };
    return { ...offer, inputs: matchingCraftInputs(offer) };
  }
  #updateBook(name: string, packet: unknown) {
    const prior = this.#offers;
    this.#bookReason = 'recipe-book-invalid';
    this.#offers = undefined; // malformed updates never leave stale entries active
    if (name === 'recipe_book_remove') {
      const { recipeIds } = removal.parse(packet);
      if (!prior) { this.#bookReason = 'recipe-book-partial'; return; }
      for (const n of recipeIds) if (!prior.delete(n)) return;
      this.#offers = prior;
      return;
    }
    if (z.object({ replace: z.literal(true) }).safeParse(packet).success) this.#bookStatus = 'rejected';
    const { replace, entries } = book.parse(packet);
    const next = replace ? new Map<number, Offer | undefined>() : prior;
    if (!next) { this.#bookReason = 'recipe-book-partial'; return; }
    if (next.size + entries.length > 8192) return;
    for (const { recipe } of entries) {
      if (next.has(recipe.displayId)) return;
      next.set(recipe.displayId, this.#offer(recipe));
    }
    this.#offers = next;
    if (replace) this.#bookStatus = 'accepted';
  }

  accept(name: string, packet: unknown): void {
    try {
      switch (name) {
        case 'login': case 'respawn': case 'start_configuration': case 'transfer': case 'end': case 'kick_disconnect':
          this.#bookReason = 'recipe-book-unknown'; this.#bookStatus = 'not-received';
          this.#tags.clear(); this.#offers = undefined; this.#menu = undefined; this.#state = -1;
          return this.#invalidate('session-reset');
        case 'declare_recipes':
          if (this.#offers) this.#bookReason = 'recipe-book-needs-refresh';
          this.#offers = undefined; return;
        case 'tags': return this.#replaceTags(packet);
        case 'recipe_book_add': case 'recipe_book_remove': return this.#updateBook(name, packet);
        case 'open_window': case 'open_horse_window':
          this.#invalidate('other-window');
          this.#menu = -1;
          this.#menu = z.object({ windowId: id.min(1) }).parse(packet).windowId;
          return;
        case 'close_window': {
          this.#invalidate('window-closed');
          const { windowId } = z.object({ windowId: id }).parse(packet);
          if (windowId === (this.#menu ?? 0)) this.#menu = undefined;
          return;
        }
        case 'set_cursor_item':
          this.#invalidate('cursor-resync');
          this.#cursor = this.#stack(z.object({ contents: slot }).parse(packet).contents);
          return;
        case 'set_player_inventory': return this.#invalidate('unsequenced-inventory');
        case 'window_items': case 'set_slot': break;
        default: return;
      }
      if (this.#menu !== undefined) return;
      const p = name === 'window_items' ? full.parse(packet) : delta.parse(packet);
      // Never stitch a 15-bit wrap into a before/after pair. A fresh full
      // frame is the only baseline after a wrap, gap or window transition.
      if (this.#state === 32767 && p.stateId === 0) {
        this.#invalidate('state-wrap'); this.#state = -1;
      }
      if (p.stateId <= this.#state) return this.#invalidate('state-replay');
      const previous = this.#state;
      this.#state = p.stateId;
      if ('items' in p) {
        if (previous >= 0 && p.stateId !== previous + 1) this.#generation++;
        const cursor = this.#stack(p.carriedItem);
        if (cursor) { this.#invalidate('occupied-cursor'); this.#cursor = cursor; return; }
        this.#slots = Object.freeze(p.items.map((raw, i) => this.#stack(raw, i)));
        this.#cursor = null;
      } else {
        if (!this.#slots || p.stateId !== previous + 1) return this.#invalidate('missing-window-delta');
        const slots = this.#slots.slice();
        slots[p.slot] = this.#stack(p.item, p.slot);
        this.#slots = Object.freeze(slots);
      }
    } catch (error) {
      if (name === 'tags' || name === 'recipe_book_add' || name === 'recipe_book_remove') this.#offers = undefined;
      else {
        const field = error instanceof z.ZodError ? error.issues[0]?.path[0] : undefined;
        this.#rejection = field === 'carriedItem' || field === 'contents' ? 'cursor-shape'
          : field === 'item' || field === 'items' ? 'slot-shape'
          : error instanceof z.ZodError ? 'packet-shape' : 'slot-policy';
        this.#invalidate('invalid-packet');
      }
    }
  }

  /** Compact inventory diagnostics only. An absent field is not an empty slot. */
  summary() {
    const alternatives: MaterialGap[] = [];
    const view = this.#project(alternatives);
    const { slots, cursor } = view.status === 'observed' ? view.inventory : view;
    const fields = { bookStatus: this.#bookStatus, stateId: view.stateId, cursor,
      ...(alternatives.length > 0 && { sameMaterialGaps: Object.freeze({ scope: 'one-batch-per-alternative',
        minimumKnown: false, executionVerified: false, truncated: alternatives.length > gapLimit,
        alternatives: Object.freeze(alternatives.slice(0, gapLimit)) }) }), ...(slots ? {
      workspace: 'inventory-2x2', result: slots[0], grid: Object.freeze(slots.slice(1, 5)),
    } : {}) };
    return view.status === 'observed'
      ? Object.freeze({ ...fields, status: view.status, recipes: view.inventory.recipes })
      : Object.freeze({ ...fields, status: view.status, reason: view.reason,
        ...(view.reason === 'invalid-packet' ? { rejection: this.#rejection } : {}) });
  }

  read(): CraftingWindowView { return this.#project(); }

  #project(gaps?: MaterialGap[]): CraftingWindowView {
    const slots = this.#slots, cursor = this.#cursor;
    const unknown = (reason: string) => Object.freeze({ status: 'unknown' as const, reason, cursor, slots,
      stateId: this.#state >= 0 ? this.#state : undefined });
    if (!slots || cursor !== null) return unknown(this.#reason);
    if (!this.#offers) return unknown(this.#bookReason);
    // Index each display once. Keep even mismatched targets so they retain
    // the original unknown disposition, never an observed empty book.
    const offers = new Map<string, Map<string, number>>();
    for (const offer of this.#offers.values()) {
      if (!offer) continue;
      let witnessed = offers.get(offer.target);
      if (!witnessed) offers.set(offer.target, witnessed = new Map());
      for (const input of offer.inputs) witnessed.set(input, offer.count);
    }
    const recipes: string[] = [];
    const targets = [...offers.keys()];
    // Passive tool facts remain in the observed slots but cannot contribute
    // to the material intersection, even if a display names a tool as input.
    const stock = { slots: slots.map(s => s && toolLife.has(s.item) ? null : s), recipes: targets };
    const idle = slots.slice(0, 5).every(slot => slot === null);
    for (const [target, witnessed] of offers) {
      const result = resolveCraft({ target }, stock);
      // At most four examples; a mixed grid might need fewer or no new items.
      if (gaps && idle && !result.ok && result.error === 'craft-materials-missing') {
        for (const { ingredient, have, required } of result.result.candidates) {
          if (gaps.length > gapLimit) break;
          const output = witnessed.get(ingredient);
          if (output && have > 0 && have < required) gaps.push(Object.freeze({ target, output, ingredient, have, required, missing: required - have }));
        }
      }
      // CraftInventory carries output names, not input restrictions. Expose an
      // output only when every material the skill could select is witnessed.
      const choices = result.ok ? [result.recipe.ingredient] : result.result.candidates
        .filter(c => c.have >= c.required).map(c => c.ingredient);
      if (choices.length && choices.every(input => witnessed.has(input))) recipes.push(target);
    }
    if (targets.length && !recipes.length) return unknown('materials-or-display-unverified');
    const inventory = Object.freeze({ origin: 'observed' as const, workspace: 'inventory-2x2', windowId: 0,
      windowGeneration: String(this.#generation), revision: String(this.#state), cursor, slots, recipes: Object.freeze(recipes) });
    return Object.freeze({ status: 'observed', stateId: this.#state, inventory });
  }
}
