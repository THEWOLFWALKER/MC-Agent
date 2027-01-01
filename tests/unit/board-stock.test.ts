import { describe, expect, it } from 'vitest';
import { boardStock } from '../../src/skills/board-stock.js';
import { resolveCraft } from '../../src/skills/inventory-recipes.js';

const empty = Object.freeze({ head:null, chest:null, legs:null, feet:null, offhand:null });
const stack = (item:string, count = 1) => Object.freeze({ item, count });
const oak = (n:number) => stack('oak_planks', n);
const all = ['oak','birch','spruce','jungle','acacia','dark_oak','mangrove','cherry','pale_oak'].map(id => `${id}_planks`);

describe('boardStock: local same-material arithmetic only', () => {
  it('shares exactly the nine local inputs and the four-board threshold with the recipe', () => {
    const recipe = resolveCraft({target:'crafting_table'}, {recipes:['crafting_table'], slots:[]});
    if (recipe.ok) throw Error('empty stock cannot supply a recipe');
    expect(recipe.result.candidates).toEqual(all.map(ingredient => ({ ingredient, have:0, required:4 })));
    const items = Object.freeze([...all].reverse().map(item => stack(item, 3)));
    expect(boardStock(items,empty)).toStrictEqual(all.map(item => ({ item,have:3,missing:1 })));
  });
  it('distinguishes complete empty evidence from absent or unsupported materials', () => {
    expect(boardStock([],empty)).toStrictEqual([]);
    expect(boardStock(['oak_log','crafting_table','bamboo_planks','warped_planks','stick'].map(id=>stack(id)),empty)).toStrictEqual([]);
    expect(boardStock([oak(4)],undefined)).toBeUndefined();
    expect(boardStock(undefined,empty)).toBeUndefined();
  });
  it('deducts all five occupied positions cumulatively and keeps a zero net row', () => {
    const equipment = Object.freeze({ head:oak(1), chest:oak(2), legs:oak(1), feet:oak(3), offhand:oak(64) });
    expect(boardStock([oak(71)],equipment)).toStrictEqual([{ item:'oak_planks',have:0,missing:4 }]);
    expect(boardStock([oak(72)],equipment)).toStrictEqual([{ item:'oak_planks',have:1,missing:3 }]);
    expect(boardStock([oak(70)],equipment)).toBeUndefined();
  });
  it('never pools two incomplete woods or chooses between complete woods', () => {
    expect(boardStock([oak(3),stack('spruce_planks',3)],empty)).toStrictEqual([
      { item:'oak_planks',have:3,missing:1 },{ item:'spruce_planks',have:3,missing:1 }]);
    expect(boardStock([oak(5),stack('spruce_planks',65)],{...empty,offhand:oak(1)})).toStrictEqual([
      { item:'oak_planks',have:4,missing:0 },{ item:'spruce_planks',have:65,missing:0 }]);
  });
  it('rejects impossible residual capacity, including non-boards occupying separate partial slots', () => {
    expect(boardStock([oak(36*64+1)],{...empty,offhand:oak(1)})).toStrictEqual([{item:'oak_planks',have:2304,missing:0}]);
    expect(boardStock([oak(36*64+2)],{...empty,offhand:oak(1)})).toBeUndefined();
    expect(boardStock([oak(35*64),stack('stone'),stack('dirt')],empty)).toBeUndefined();
  });
  it('rejects contradictory or incomplete evidence without leaking a partial report', () => {
    for (const equipment of [null, {}, {...empty,head:undefined}, {...empty,extra:null}, Object.create(empty),
      {...empty,offhand:stack('stone')}, {...empty,chest:oak(65)}, {...empty,head:oak(0)}, {...empty,feet:oak(1.5)}]) {
      expect(boardStock([oak(70)],equipment)).toBeUndefined();
    }
    for (const items of [null, {}, [oak(1),oak(2)], [oak(4),null], new Array(1), [oak(NaN)], [oak(1.5)], [oak(-1)],
      [oak(0)], [oak(41*64+1)], [stack('Oak')], [stack('')], [stack('a'.repeat(65))], [{...oak(4),slot:9}]]) {
      expect(boardStock(items,empty)).toBeUndefined();
    }
  });
});
