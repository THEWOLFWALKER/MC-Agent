import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { inventoryProfile, inventoryScope, pair, type InventoryItem } from '../../web/src/api.js';

// The application is built with JSX; the Node test tsconfig excludes TSX.
const modulePath = '../../web/src/InventoryView.tsx';
const { inventoryComparison } = await import(modulePath);
const context = { serverProfileId: inventoryProfile, accountId: 'test', worldGenerationId: 'world',
  dimension: 'minecraft:overworld', connectionEpoch: 'c1', bodyEpoch: 'b1' };
const scope = inventoryScope(context)!;
const items = (counts: Record<string,number>): InventoryItem[] => Object.entries(counts).map(([item,count]) => ({item,count}));
let wall = 100000, mono = 0;
beforeEach(async () => {
  const storage = new Map();
  vi.stubGlobal('sessionStorage',{getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)});
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({paired:true,expiresInMs:60000,csrfToken:'c'.repeat(48)})));
  await pair('fixture');
  wall = 100000; mono = 0;
  vi.spyOn(Date,'now').mockImplementation(() => wall);
  vi.spyOn(performance,'now').mockImplementation(() => mono);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('manual reads compare by item even when total stays the same, including empty and no change', () => {
  const history = inventoryComparison();
  const read = (revision:string, counts:Record<string,number>) => {
    history.begin(scope, wall, mono);
    history.complete(scope, revision, items(counts));
    return history.changes();
  };
  expect(read('r1',{dirt:3,stick:2})).toBeUndefined();
  expect(read('r2',{dirt:2,stone:3})).toEqual(items({dirt:-1,stick:-2,stone:3}));
  expect(read('r3',{stone:3,dirt:2})).toEqual([]);
  expect(read('r4',{})).toEqual(items({stone:-3,dirt:-2}));
  expect(read('r5',{sand:1})).toEqual(items({sand:1}));
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each(['wall','mono','backwards','same revision','reconnect','re-pair','closed','reentry','invalid'])('discard comparison on %s', async event => {
  const history = inventoryComparison();
  history.begin(scope,wall,mono);
  history.complete(scope,'r1',items({dirt:2}));
  if(event==='closed') history.clear();
  if(event==='re-pair') await pair('again');
  if(event==='reconnect') history.check(inventoryScope({...context,bodyEpoch:'other'}));
  if(event==='invalid') history.check(undefined);
  if(event==='reentry') history.begin(scope,wall,mono);
  history.begin(scope,wall,mono);
  if(event==='wall') wall+=10000;
  if(event==='mono') mono+=10000;
  if(event==='backwards') wall--;
  history.complete(scope,event==='same revision'?'r1':'r2',items({dirt:1}));
  expect(history.changes()).toBeUndefined();
});

test('an in-flight first read and later manual refresh never extend the first ten seconds', () => {
  const history = inventoryComparison();
  history.begin(scope,wall,mono);
  wall+=5000; mono+=5000;
  history.complete(scope,'r1',items({dirt:1}));
  history.check(scope);
  history.begin(scope,wall,mono);
  wall+=4999; mono+=4999;
  history.complete(scope,'r2',items({dirt:2}));
  expect(history.changes()).toEqual(items({dirt:1}));
  mono++;
  expect(history.changes()).toBeUndefined();
  history.begin(scope,wall,mono);
  history.complete(scope,'r3',items({dirt:4}));
  expect(history.changes()).toEqual(items({dirt:2}));
});

test('conflicting data for one frame cannot become a baseline for a later refresh', () => {
  const history = inventoryComparison();
  for (const [revision, count] of [['r1',1],['r1',2],['r2',3]] as const) {
    history.begin(scope,wall,mono);
    history.complete(scope,revision,items({dirt:count}));
    expect(history.changes()).toBeUndefined();
  }
});

test('a repeated frame does not refresh the original baseline deadline', () => {
  const history = inventoryComparison();
  for (const revision of ['r1','r1','r2']) {
    history.begin(scope,wall,mono);
    history.complete(scope,revision,items({dirt:1}));
    expect(history.changes()).toBeUndefined();
    wall+=5000; mono+=5000;
  }
});
