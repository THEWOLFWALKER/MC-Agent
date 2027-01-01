import {expect,it} from 'vitest';
import {PlayerInventory} from '../../src/adapters/minecraft/inventory.js';

it.each([0,5,6,7,8,9,44,45])('does not equate an absent slot %i with an explicit empty stack',slot=>{
  const bag=new PlayerInventory(()=> 'dirt');
  const items=Array.from({length:46},()=>({itemCount:0}));
  const full={windowId:0,stateId:1,items,carriedItem:{itemCount:0}};
  bag.reset(full); expect(bag.read()).toEqual([]);
  delete items[slot];
  expect(()=>bag.reset(full)).toThrow();expect(bag.read()).toBeUndefined();
});
