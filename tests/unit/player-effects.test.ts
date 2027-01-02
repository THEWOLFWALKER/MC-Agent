import { expect, it, vi } from 'vitest';
import { bagFixture } from '../integration/helpers/bag-continuity.js';
import { connectMinecraft, minecraftEffectCount, minecraftInventory } from '../../src/adapters/minecraft/candidate.js';

it.each([true, false])('reads only a current original healthy frame and the same player mirror (first bag %s)', async bag => {
  const { root, bot, health, packet, write } = bagFixture();
  const session = await connectMinecraft({ root, username:'Observer', world:'offline', port:12345, maxDigs:0, materials:[] }, undefined, bag ? true : undefined);
  const frame = () => session.bodyAdapter.observe();
  const effects = (value: unknown) => Object.defineProperty(bot.entity, 'effects', { configurable: true, value });
  try {
    const blank = await frame();
    expect(minecraftEffectCount(blank)).toBeUndefined();
    effects({ 0: { privateName: 'not-disclosed' }, 9: {} });
    const first = await frame();
    expect(minecraftEffectCount(first)).toBe(2);
    expect(JSON.stringify(first)).not.toContain('not-disclosed');
    expect(minecraftEffectCount({ ...first })).toBeUndefined();
    packet('keep_alive', {});
    expect(minecraftEffectCount(first)).toBeUndefined();
    effects({ 9: {} });
    const next = await frame();
    expect(minecraftEffectCount(next)).toBe(1);
    const sameRevision = await frame();
    expect(minecraftEffectCount(next)).toBeUndefined();
    expect(minecraftEffectCount(sameRevision)).toBe(1);
    effects({});
    expect(minecraftEffectCount(await frame())).toBeUndefined();
    effects({ 1: {} });
    const before = await frame();
    health(19);
    expect(minecraftEffectCount(before)).toBeUndefined();
    health(20);
    bot.entity = { ...bot.entity };
    effects({ 1: {} });
    expect(minecraftEffectCount(await frame())).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  } finally { await session.body.shutdown(); }
});

it('omits malformed, empty and over-limit mirrors without invoking accessors or breaking the inventory', async () => {
  const { root, bot, write } = bagFixture();
  const session = await connectMinecraft({ root, username:'Observer', world:'offline', port:12345, maxDigs:0, materials:[] });
  try {
    const get = vi.fn(() => { throw Error('unexpected access'); });
    const values = [undefined, null, [], {}, new Map(), { '01': {} }, { extra: {} }, { 1: null }, { 1: [] }, { 1: 2 },
      { 1: {}, [Symbol()]: {} }, Object.defineProperty({ 1: {} }, '2', { value: {} }),
      Object.create({ 1: {} }), Object.defineProperty({}, '1', { get, enumerable: true }),
      new Proxy({ 1: {} }, { ownKeys: get }), Object.fromEntries(Array.from({ length: 65 }, (_, i) => [i, {}]))];
    for (const value of values) {
      Object.defineProperty(bot.entity, 'effects', { configurable: true, value });
      const frame = await session.bodyAdapter.observe();
      expect(minecraftEffectCount(frame)).toBeUndefined();
      expect(minecraftInventory(frame)).toEqual([]);
    }
    Object.defineProperty(bot.entity, 'effects', { configurable: true, get });
    expect(minecraftEffectCount(await session.bodyAdapter.observe())).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  } finally { await session.body.shutdown(); }
});
