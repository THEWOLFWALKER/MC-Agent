import { expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeOwnershipLock } from '../../src/execution/ownership.js';
import { parseProfileConfig } from '../../src/config/profile.js';
import { createRuntime, createMinecraftRuntime } from '../../src/execution/factory.js';
import { FakeClientBridge } from '../../src/bridge/fake/index.js';
import { observationBinding } from '../../src/motor/observation-authority.js';
import { PlayerInventory, singleGain } from '../../src/adapters/minecraft/inventory.js';
import { approvedMinecraft, minecraftProfile, requireCandidateSettings } from '../../src/adapters/minecraft/candidate.js';

const settings = { profile: 'minecraft-26.1-candidate', targetHost: '127.0.0.1', targetPort: 50001,
  allowMinecraftUpstream: true, candidate: { root: '/operator/isolated', username: 'TestPlayer', world: 'local-forest' } };
it('requires an explicit paired local mode; never treats missing or forged sessions as a simulated body', () => {
  const config = parseProfileConfig(settings, 'serve');
  expect(requireCandidateSettings(config).maxDigs).toBe(0);
  for (const extra of [{ targetHost: 'not-local' }, { allowMinecraftUpstream: false }, { listenPort: 20 }, { candidate: undefined }])
    expect(() => requireCandidateSettings({ ...config, ...extra })).toThrow();
  expect(() => parseProfileConfig({ ...settings, profile: 'simulated' }, 'serve')).toThrow();
  expect(() => parseProfileConfig(settings, 'bridge')).toThrow();
  expect(() => createRuntime({ profile: minecraftProfile })).toThrow('candidate-session-required');
  const fake = new FakeClientBridge();
  expect(approvedMinecraft(fake)).toBe(false);
  expect(() => createRuntime({ profile: minecraftProfile, body: fake })).toThrow('candidate-session-required');
  expect(observationBinding({ source: 'observed-server' } as never)).toBeUndefined();
});
it('rejects partial inventory and unrelated gains, and never leaks components', () => {
  const inventory = new PlayerInventory(id => ['dirt', 'spruce_log'][id]);
  expect(inventory.read()).toBeUndefined();
  const first = { windowId: 0, stateId: 1, items: Array(46).fill({ itemCount: 0 }), carriedItem: { itemCount: 0 } };
  expect(() => inventory.reset({ ...first, items: [] })).toThrow();
  inventory.reset(first);expect(inventory.read()).toEqual([]);
  const before = inventory.read()!;
  const item = { itemCount: 1, itemId: 0, components: ['ignored'] };
  inventory.update({ windowId: 0, stateId: 2, slot: 36, item });
  expect(inventory.read()).toEqual([{ slot: 36, item: 'dirt', count: 1 }]);
  expect(singleGain(before, inventory.read()!, 'spruce_log')).toBe(false);
  inventory.update({ windowId: 0, stateId: 3, slot: 36, item: { ...item, itemId: 1 } });
  expect(singleGain(before, inventory.read()!, 'spruce_log')).toBe(true);
  expect(() => inventory.update({ windowId: 0, stateId: 2, slot: 36, item })).toThrow();
  expect(() => inventory.reset({ ...first, carriedItem: item })).toThrow();expect(inventory.read()).toBeUndefined();
});
it('acquires the canonical DB lock before any network attempt and frees it after startup failure', async () => {
  const db = join(mkdtempSync(join(tmpdir(), 'mc-owner-')), 'player.sqlite');
  const owner = new RuntimeOwnershipLock(db); owner.acquire();
  const connect = vi.fn(async () => { throw new Error('connection-refused'); });
  try {
    await expect(createMinecraftRuntime({ db }, connect)).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  } finally { owner.release(); }
  await expect(createMinecraftRuntime({ db }, connect)).rejects.toThrow('connection-refused');
  expect(connect).toHaveBeenCalledTimes(1);
  const reopened = createRuntime({ db }); expect(reopened.ownership?.held).toBe(true); await reopened.close();
});
