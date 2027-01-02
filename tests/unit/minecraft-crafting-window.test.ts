import { describe, expect, it } from 'vitest';
import * as windowModule from '../../src/adapters/minecraft/crafting-window.js';

// Decoded protocol 775 shapes. Recipe book examples are offline fixtures, NOT a
// claim that an archive, an unlocked client, or the server supplied this book.
const ids = new Map([[36,'oak_planks'], [134,'oak_log'], [333,'crafting_table'], [947,'stick'],
  [752,'oak_button'], [768,'oak_pressure_plate'], [10100,'birch_planks'], [10101,'birch_log'],
  [914,'wooden_pickaxe'],[924,'stone_pickaxe'],[981,'diamond_pickaxe'],[10102,'spruce_planks']]);
const empty = () => ({ itemCount: 0 });
const stack = (itemId: number, itemCount = 1) => ({ itemCount, itemId, addedComponentCount: 0,
  removedComponentCount: 0, components: [], removeComponents: [] });
const item = (data: number) => ({ type: 'item', data });
function full(stateId = 1, held = 4) {
  const items: ReturnType<typeof empty>[] = Array.from({ length: 46 }, empty);
  if (held) items[36] = stack(36, held);
  return { windowId: 0, stateId, items, carriedItem: empty() };
}
function entry(displayId = 10, output = 947, count = 4, width = 1, height = 2, material = 36) {
  const ingredients = Array.from({ length: width * height }, () => item(material));
  const data = { width, height, ingredients, result: { type: 'item_stack', data: stack(output, count) }, craftingStation: item(333) };
  return { recipe: { displayId, display: { type: 'crafting_shaped', data }, group: 0, category: 'crafting_misc',
    craftingRequirements: ingredients.map(() => ({ ids: [material] })) }, flags: { notification: false, highlight: false } };
}
const book = (...entries: unknown[]) => ({ replace: true, entries });
function create() {
  expect(windowModule.CraftingWindow).toBeTypeOf('function');
  return new windowModule.CraftingWindow(id => ids.get(id));
}
function ready() {
  const w = create();
  w.accept('recipe_book_add', book(entry()));
  w.accept('window_items', full());
  expect(w.read()).toMatchObject({ status: 'observed', stateId: 1, inventory: { workspace: 'inventory-2x2',
    origin: 'observed', cursor: null, windowId: 0, recipes: ['stick'] } });
  return w;
}
function observed(w: ReturnType<typeof create>) {
  const result = w.read();
  if (result.status !== 'observed') throw Error(result.reason);
  return result.inventory;
}
const update = (stateId: number, slot = 0, value: ReturnType<typeof empty> = empty()) => ({ windowId: 0, stateId, slot, item: value });

describe('passive player window', () => {
  it('marks bounded examples as truncated, never a complete list or a minimum', () => {
    const w = create(), packet = full(1,1);
    packet.items[10] = stack(10100); packet.items[11] = stack(10102);
    w.accept('window_items', packet);
    w.accept('recipe_book_add',book(...[36,10100,10102].flatMap((id,i) => [
      entry(i,947,4,1,2,id), entry(i+3,333,1,2,2,id),
    ])));
    const summary = w.summary();
    expect(summary).toMatchObject({ sameMaterialGaps:{ truncated:true, minimumKnown:false, executionVerified:false } });
    expect(summary).toHaveProperty('sameMaterialGaps.alternatives.length',4);
    expect(JSON.stringify(summary).length).toBeLessThan(900);
  });
  it('keeps alternative plank deficits separate even if combined stock would cover the grid', () => {
    const w = create(), packet = full(1, 1);
    packet.items[9] = stack(36); packet.items[44] = stack(10100,2);
    packet.items[45] = stack(36,3); packet.items[5] = stack(10100,2);
    w.accept('window_items',packet);
    w.accept('recipe_book_add',book(entry(),entry(14,947,4,1,2,10100),
      entry(11,333,1,2,2),entry(12,333,1,2,2,10100),entry(13,333,1,2,2)));
    const summary = w.summary();
    expect(summary).toMatchObject({ status:'observed', recipes:['stick'], sameMaterialGaps:{ alternatives:[
      { target:'crafting_table',output:1,ingredient:'oak_planks',have:2,required:4,missing:2 },
      { target:'crafting_table',output:1,ingredient:'birch_planks',have:2,required:4,missing:2 },
    ] } });
    w.accept('set_slot',update(2,44,stack(10100,4)));
    expect(w.summary()).not.toHaveProperty('sameMaterialGaps');
  });
  it('requires an exact rule, matching requirements, partial stock, empty grid and continuous full baseline', () => {
    const w = create(), wrong = entry();
    wrong.recipe.craftingRequirements[0]!.ids = [10100];
    w.accept('window_items',full(1,1));
    for (const r of [entry(1,947,1),entry(2,947,4,2,1),entry(3,947,4,1,2,10100),wrong]) {
      w.accept('recipe_book_add',book(r));
      expect(w.summary()).not.toHaveProperty('sameMaterialGaps');
    }
    w.accept('recipe_book_add',book(entry()));
    expect(w.summary()).toHaveProperty('sameMaterialGaps');
    for (let i = 0; i <= 4; i++) {
      w.accept('set_slot',update(2+i*2,i,stack(36)));
      expect(w.summary()).not.toHaveProperty('sameMaterialGaps');
      w.accept('set_slot',update(3+i*2,i));
      expect(w.summary()).toHaveProperty('sameMaterialGaps');
    }
    w.accept('set_slot',update(13));
    expect(w.summary()).not.toHaveProperty('sameMaterialGaps');
    w.accept('window_items',{...full(14,1),carriedItem:stack(36)});
    expect(w.summary()).not.toHaveProperty('sameMaterialGaps');
    w.accept('window_items',full(15,1));
    w.accept('declare_recipes',{});
    expect(w.summary()).not.toHaveProperty('sameMaterialGaps');
  });
  it('does not infer availability from stock, local predictions, settings or a partial recipe book', () => {
    const w = create();
    w.accept('window_items', full());
    for (const name of ['window_click','recipe_book_settings','declare_recipes','place_ghost_recipe','recipe_book_add']) {
      w.accept(name, { ...book(entry()), replace: false });
      expect(w.read()).toMatchObject({ status: 'unknown' });
    }
    w.accept('recipe_book_add', book());
    expect(observed(w).recipes).toEqual([]);
  });
  it('copies inbound data and freezes every exported collection and stack', () => {
    const w = create(), packet = full(), recipe = entry();
    w.accept('window_items', packet); w.accept('recipe_book_add', book(recipe));
    packet.items[36]!.itemCount = 0; recipe.recipe.display.data.result.data.itemId = 333;
    const first = observed(w);
    expect(first.slots).toHaveLength(46);
    expect(first.slots[36]).toEqual({ item: 'oak_planks', count: 4 });
    expect(first.recipes).toEqual(['stick']);
    for (const value of [w.read(), first, first.slots, first.slots[36], first.recipes]) expect(Object.isFrozen(value)).toBe(true);
    w.accept('set_slot', update(2, 36, stack(36, 2)));
    expect(observed(w).slots[36]?.count).toBe(2);
    expect(first.slots[36]?.count).toBe(4);
  });
  it('does not invent input placements or consumption from the table-agent.ndjson:11-26 result trace', () => {
    const w = ready();
    for (const [i, id] of [752,768,0,333,0,768,752,0].entries()) {
      w.accept('set_slot', update(i + 2, 0, id ? stack(id) : empty()));
      expect(observed(w).slots[0]?.item).toBe(ids.get(id));
      expect(observed(w).slots.slice(1, 5)).toEqual([null,null,null,null]);
      expect(observed(w).recipes).toEqual(['stick']);
    }
    for (let slot = 1; slot < 5; slot++) w.accept('set_slot', update(slot + 9, slot));
    expect(observed(w).slots[36]?.count).toBe(4);
    expect(observed(w).revision).toBe('13');
  });
  it('projects only independently supplied grid contents, including a shifted shape', () => {
    const w = ready();
    w.accept('set_slot', update(2, 2, stack(36)));
    w.accept('set_slot', update(3, 4, stack(36)));
    w.accept('set_slot', update(4, 0, stack(947, 4)));
    expect(observed(w).slots.slice(0,5)).toEqual([{ item: 'stick', count: 4 },null,{ item: 'oak_planks', count: 1 },null,{ item: 'oak_planks', count: 1 }]);
  });
  it.each([update(1), update(0), update(3), update(1.5), update(2,-1), update(2,46), update(2,5,stack(9999)),
    update(2,9,stack(36,65)), update(2,9,stack(36,1.5)), update(2,0,{...stack(36),addedComponentCount:1} as ReturnType<typeof empty>),
    { ...update(2), windowId: 7 }])('bad delta %j poisons the baseline until full synchronization', packet => {
      const w = ready();
      w.accept('set_slot', packet); w.accept('set_slot', update(2));
      expect(w.read().status).toBe('unknown');
    });
  it('does not treat 15-bit wrap or a null wire item as an empty slot', () => {
    const w = create(); w.accept('recipe_book_add', book(entry())); w.accept('window_items', full(32767));
    const old = observed(w);
    w.accept('set_slot', update(0)); expect(w.read().status).toBe('unknown');
    w.accept('window_items', full(1)); expect(observed(w).windowGeneration).not.toBe(old.windowGeneration);
    w.accept('set_slot', { ...update(2), item: null }); expect(w.read().status).toBe('unknown');
  });
  it('a full-state gap cannot bridge an earlier observation pair', () => {
    const w = ready(), before = observed(w);
    w.accept('window_items', full(6));
    expect(observed(w).windowGeneration).not.toBe(before.windowGeneration);
  });
  it.each([full(1), { ...full(2), origin: 'prediction' }, full(0), { ...full(3), items: Array(46) }, { ...full(3), items: full().items.slice(1) },
    { ...full(3), carriedItem: undefined }, { ...full(3), windowId: 1 }, { ...full(3), stateId: -1 }])('rejects malformed or old full sync %#', packet => {
      const w = ready(); w.accept('window_items', packet); expect(w.read().status).toBe('unknown');
    });
  it('post-furnace resync cannot borrow the old window state or silently clear an occupied cursor', () => {
    const w = ready(), old = observed(w);
    w.accept('open_window', { windowId: 7 });
    w.accept('window_items', full(2)); expect(w.read().status).toBe('unknown');
    w.accept('close_window', { windowId: 7 });
    w.accept('set_slot', update(4)); expect(w.read().status).toBe('unknown');
    w.accept('window_items', { ...full(5), carriedItem: stack(134) });
    expect(w.read()).toMatchObject({ status: 'unknown', cursor: { item: 'oak_log', count: 1 } });
    w.accept('set_cursor_item', { contents: empty() }); expect(w.read().status).toBe('unknown');
    w.accept('window_items', full(6)); expect(observed(w).windowGeneration).not.toBe(old.windowGeneration);
  });
  it.each(['set_cursor_item','set_player_inventory','open_horse_window','respawn','transfer','start_configuration','login','end'])('%s invalidates the old menu', name => {
    const w = ready(); w.accept(name, { contents: stack(36) }); expect(w.read().status).toBe('unknown');
    if (name === 'set_cursor_item') expect(w.read()).toMatchObject({ cursor: { item: 'oak_planks', count: 1 } });
    if (name === 'respawn') { w.accept('window_items', full(2)); expect(w.read().status).toBe('unknown'); }
  });
});

describe('recipe display evidence', () => {
  it('applies replacements, additions and removals by display id, not result id', () => {
    const w = ready();
    w.accept('recipe_book_add', { replace: false, entries: [entry(11,333,1,2,2), entry(12)] });
    expect(observed(w).recipes).toEqual(['stick','crafting_table']);
    w.accept('recipe_book_remove', { recipeIds: [10] });
    expect(observed(w).recipes).toEqual(['crafting_table','stick']);
    w.accept('recipe_book_remove', { recipeIds: [12] });
    expect(observed(w).recipes).toEqual(['crafting_table']);
    w.accept('recipe_book_add', book()); expect(observed(w).recipes).toEqual([]);
  });
  it('accepts an explicit shapeless recipe from another species and moved storage slot', () => {
    const w = create(), baseline = full(1,0); baseline.items[17] = stack(10101);
    const recipe = entry(22,10100,4,1,1,10101).recipe;
    const { ingredients, result, craftingStation } = recipe.display.data;
    w.accept('recipe_book_add', book({ recipe: { ...recipe, display: { type: 'crafting_shapeless', data: { ingredients, result, craftingStation } } } }));
    w.accept('window_items', baseline);
    expect(observed(w).recipes).toEqual(['birch_planks']);
  });
  it.each(['quantity','wrong-ingredient','missing-requirements','tag-only','wrong-count','wrong-shape','wrong-station','duplicate-id','bad-result'])('%s cannot authorize a recipe', fault => {
    const w = ready(), candidate = entry();
    const { recipe } = candidate, { data } = recipe.display;
    if (fault === 'quantity') w.accept('set_slot', update(2,36,stack(36,1)));
    if (fault === 'wrong-ingredient') recipe.craftingRequirements[0]!.ids = [134];
    if (fault === 'missing-requirements') Reflect.deleteProperty(recipe,'craftingRequirements');
    if (fault === 'tag-only') Object.assign(data.ingredients[0]!, { type:'tag', data:'minecraft:planks' });
    if (fault === 'wrong-count') data.result.data.itemCount = 1;
    if (fault === 'wrong-shape') Object.assign(data,{ width:2, height:1 });
    if (fault === 'wrong-station') data.craftingStation = item(947);
    if (fault === 'bad-result') data.result.data.itemId = 9999;
    w.accept('recipe_book_add', fault === 'duplicate-id' ? book(candidate,candidate) : book(candidate));
    expect(w.read()).toMatchObject({ status: 'unknown' });
  });
  it('does not expose an output that could select an unobserved ingredient alternative', () => {
    const w = ready(); w.accept('set_slot', update(2, 20, stack(10100, 2)));
    expect(w.read().status).toBe('unknown');
    w.accept('recipe_book_add', { replace:false, entries:[entry(11,947,4,1,2,10100)] });
    expect(observed(w).recipes).toEqual(['stick']);
  });
  it('drops unsupported workspaces, not a real 2x2 display, and invalidates on book reload', () => {
    const w = ready(), other = entry(12); other.recipe.display.type = 'furnace';
    w.accept('recipe_book_add', book(other,entry(11,333,1,3,3),entry()));
    expect(observed(w).recipes).toEqual(['stick']);
    w.accept('declare_recipes', {}); expect(w.read().status).toBe('unknown');
  });
});

it('resolves tag displays only against item tags from the same session, never block tags or a cached roster', () => {
  const w = create();
  const recipe = entry().recipe;
  const tagged = { recipe: { ...recipe, display: { ...recipe.display, data: { ...recipe.display.data,
    ingredients: Array(2).fill({ type:'tag', data:'minecraft:planks' }) } },
    craftingRequirements: Array(2).fill({ name:'minecraft:planks' }) } };
  const tags = [{ tagName:'minecraft:planks', entries:[36] }];
  w.accept('window_items', full());
  w.accept('tags', { tags:[{ tagType:'minecraft:block', tags }] });
  w.accept('recipe_book_add', book(tagged)); expect(w.read().status).toBe('unknown');
  w.accept('tags', { tags:[{ tagType:'minecraft:item', tags }] });
  w.accept('recipe_book_add', book(tagged)); expect(observed(w).recipes).toEqual(['stick']);
  w.accept('respawn', {}); w.accept('window_items', full()); w.accept('recipe_book_add', book(tagged));
  expect(w.read().status).toBe('unknown');
});
it('unsupported displays in an otherwise valid book are not offered and do not erase witnessed entries', () => {
  const w = ready();
  const other = entry(11,752,1,1,1);
  Object.assign(other.recipe.display.data.ingredients[0]!, { type:'with_remainder' });
  w.accept('recipe_book_add', book(other, entry()));
  expect(observed(w).recipes).toEqual(['stick']);
});
it('a malformed book does not erase the separate player-window facts', () => {
  const w = ready();
  w.accept('recipe_book_remove', { recipeIds: [null] });
  expect(w.read()).toMatchObject({ status:'unknown', stateId:1, cursor:null, slots:expect.any(Array) });
  w.accept('recipe_book_add', book(entry())); expect(observed(w).recipes).toEqual(['stick']);
});

const worn = (itemId = 924, data = 79) => ({ ...stack(itemId), addedComponentCount:1, components:[{ type:'damage', data }] });
describe('passive component exception', () => {
  it.each([[9,914,3],[36,914,58],[39,924,79],[44,924,130]])('accepts one intact tool at storage slot %i, never as a material', (slot, id, damage) => {
    const w = ready();
    w.accept('set_slot', update(2,slot,worn(id,damage)));
    const summary = w.summary();
    expect(summary).toMatchObject({ bookStatus:'accepted', stateId:2, ...(slot === 36 ? { status:'unknown' } : { status:'observed', recipes:['stick'] }) });
    expect(JSON.stringify(summary)).not.toMatch(/damage|pickaxe|components/);
    w.accept('recipe_book_add', book(entry(10,947,4,1,2,id)));
    expect(w.read().status).toBe('unknown');
  });
  it.each([0,1,4,5,8,45])('disallows tool exception outside storage at slot %i', slot => {
    const w = ready(); w.accept('set_slot',update(2,slot,worn()));
    expect(w.summary()).toMatchObject({ status:'unknown', reason:'invalid-packet', rejection:'slot-policy' });
  });
  it.each([worn(36),worn(134),worn(981),worn(914,59),worn(924,131),worn(924,-1),worn(914,0.5),
    { ...worn(), itemCount:2 }, { ...worn(), removedComponentCount:1, removeComponents:[{ type:'damage' }] },
    { ...worn(), addedComponentCount:2, components:[...worn().components,...worn().components] },
    { ...worn(), components:[{ type:'untrusted-key', data:'private-label' }] },
    { ...worn(), components:[{ type:'damage', data:3, extra:'private-label' }] }])('rejects unauthorized component %# without leaking values', raw => {
    const w = ready(); const p = full(2); p.items[12] = raw; w.accept('window_items',p);
    expect(w.summary()).toMatchObject({ status:'unknown', reason:'invalid-packet', bookStatus:'accepted', rejection:expect.stringMatching(/^slot-(policy|shape)$/) });
    expect(JSON.stringify(w.summary())).not.toMatch(/private-label|untrusted-key|damage|pickaxe|components/);
  });
  it('keeps cursor and recipe result schemas strict, distinguishes rejected and missing replacement', () => {
    const w = create(); w.accept('window_items',{ ...full(), carriedItem:worn() });
    expect(w.summary()).toMatchObject({ rejection:'cursor-shape', bookStatus:'not-received' });
    w.accept('window_items',full(2)); w.accept('recipe_book_add',{ replace:true, entries:[null] });
    expect(w.summary()).toMatchObject({ bookStatus:'rejected', reason:'recipe-book-invalid' });
    const offer = entry(); Object.assign(offer.recipe.display.data.result,{ data:worn() });
    w.accept('recipe_book_add',book(offer)); expect(w.summary()).toMatchObject({ bookStatus:'rejected' });
    w.accept('recipe_book_add',book(entry())); expect(w.summary()).toMatchObject({ bookStatus:'accepted' });
    w.accept('tags',{}); expect(w.summary()).toMatchObject({ status:'unknown', reason:'recipe-book-needs-refresh', bookStatus:'accepted' });
    w.accept('end',{}); expect(w.summary()).toMatchObject({ bookStatus:'not-received' });
  });
});
