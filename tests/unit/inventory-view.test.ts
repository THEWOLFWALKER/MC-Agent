import { expect, it, vi } from 'vitest';
import { projectInventoryView } from '../../src/control/inventory-view.js';
import { createControlServer } from '../../src/server/index.js';
import { ControlService } from '../../src/control/service.js';
import { createRuntime } from '../../src/execution/factory.js';

const stack = { slot: 5, item: 'oak_log', count: 64 };
const unknown = { state: 'unknown' };
const complete = { state: 'complete', revision: '12', scope: 'player-5-45' };

it('keeps all 41 distinct player holdings including both boundary slots', () => {
  const slots = Array.from({ length: 41 }, (_, i) => ({ slot: 5 + i, item: `item_${i + 10}`, count: 1 }));
  const items = slots.map(({ item, count }) => ({ item, count }));
  expect(projectInventoryView('12', 41, slots.reverse())).toEqual({ ...complete, items });
});

it('aggregates only ID and count without exposing slots or private stack properties', () => {
  const slots = [{ ...stack, components: 'private' }, { ...stack, slot: 45 }, { slot: 12, item: 'dirt', count: 1 }];
  expect(projectInventoryView('12', 129, slots)).toEqual({ ...complete, items: [{ item: 'dirt', count: 1 }, { item: 'oak_log', count: 128 }] });
});

it('reports empty only with a verified zero and an explicit empty list', () => {
  expect(projectInventoryView('12', 0, [])).toEqual({ ...complete, items: [] });
  for (const total of [undefined, -1, 1, Number.NaN, 0.5]) expect(projectInventoryView('12', total, [])).toEqual(unknown);
  expect(projectInventoryView('12', 0, undefined)).toEqual(unknown);
  expect(projectInventoryView('12', 0, [stack])).toEqual(unknown);
  expect(projectInventoryView('12', 65, [stack])).toEqual(unknown);
  for (const revision of ['unknown', '01', '', '-1']) expect(projectInventoryView(revision, 64, [stack])).toEqual(unknown);
});

it('rejects the whole result for invalid or repeated slots, unsafe IDs and corrupt counts even when totals agree', () => {
  for (const slot of [4, 5, 5.5, 46, NaN]) expect(projectInventoryView('12', 128, [stack, { ...stack, slot }])).toEqual(unknown);
  for (const item of ['', ' BAD', 'minecraft:dirt', 'bad.item', 'x'.repeat(65)]) expect(projectInventoryView('12', 64, [{ ...stack, item }])).toEqual(unknown);
  for (const count of [0, -1, 65, 1.5, NaN]) expect(projectInventoryView('12', count + 64, [stack, { ...stack, slot: 6, count }])).toEqual(unknown);
  expect(projectInventoryView('12', 64, [stack, ...Array(1)])).toEqual(unknown);
  const slots = Array.from({ length: 41 }, (_, i) => ({ slot: i + 5, item: 'dirt', count: 1 }));
  slots[40]!.item = 'INVALID';
  expect(projectInventoryView('12', 41, slots)).toEqual(unknown);
});

it('never reads status for legacy open, raw tokens or ambiguous inventory queries', async () => {
  const control = new ControlService();
  const status = vi.spyOn(control, 'status');
  for (const cliBearer of [undefined, 'fixture']) {
    const app = createControlServer(control, { cliBearer });
    try {
      for (const query of ['view=inventory', 'view=inventory&view=inventory', 'view=inventory&extra=1', 'view=wrong', 'view=inventory&']) {
        const headers = { authorization: query === 'view=inventory' ? 'fixture' : 'Bearer fixture' };
        const response = await app.inject({ url: `/api/v1/status?${query}`, headers });
        expect(response.statusCode).toBe(query === 'view=inventory' ? 401 : 400);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(status).not.toHaveBeenCalled();
      }
    } finally { await app.close(); }
  }
});

it('adds unknown only for explicit reads on simulated and closed runtimes', async () => {
  const runtime = createRuntime({ profile: 'simulated' });
  try {
    expect(runtime.control.status()).not.toHaveProperty('inventoryView');
    expect(runtime.control.status('inventory')).toHaveProperty('inventoryView', unknown);
  } finally { await runtime.close(); }
  expect(runtime.control.status('inventory')).toHaveProperty('inventoryView', unknown);
  expect(runtime.control.status()).not.toHaveProperty('inventoryView');
});
