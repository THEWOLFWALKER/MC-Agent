import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { expect, it, vi } from 'vitest';
import { transfer } from '../../src/fixtures/loopback-transfer.js';

const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
function pair() {
  const write = vi.fn();
  const from = Object.assign(new EventEmitter(), { write, destroy: vi.fn() }) as unknown as Socket;
  const to = Object.assign(new EventEmitter(), { destroy: vi.fn() }) as unknown as Socket;
  return { from, to, write, send: (s: string, signal?: AbortSignal) => transfer(from, to, Buffer.from(s), signal) };
}

it('drains dispatched bytes on cancellation before admitting the next writer', async () => {
  const { to, write, send } = pair();
  const signal = new AbortController();
  const first = send('ab', signal.signal), next = send('c');
  await flush();
  signal.abort(new Error('withdrawn'));
  to.emit('data', Buffer.from('a')); await flush();
  expect(write).toHaveBeenCalledTimes(1);
  to.emit('data', Buffer.from('b'));
  await expect(first).rejects.toThrow('withdrawn');
  await flush(); expect(write).toHaveBeenCalledTimes(2);
  to.emit('data', Buffer.from('c')); await next;
  expect(to.listenerCount('data')).toBe(0);
});

it.each(['ax', 'abc'])('rejects corrupted or surplus bytes (%s)', async wire => {
  const { to, send } = pair(); const first = send('ab');
  await flush(); to.emit('data', Buffer.from(wire));
  await expect(first).rejects.toThrow('fixture-relay-byte-mismatch');
  expect(to.eventNames()).toEqual([]);
});

it.each(['late', 'wrong', 'throw'])('rejects queued and future writes on an untrusted stream: %s', async failure => {
  const { from, to, write, send } = pair();
  const destroy = vi.fn(function (this: Socket) { Object.assign(this, { destroyed: true }); });
  Object.assign(from, { destroy }); Object.assign(to, { destroy });
  if (failure === 'throw') write.mockImplementationOnce(() => { throw Error('write-failed'); });
  const first = send('same'), second = send('same').catch((e: Error) => e.message);
  await flush();
  if (failure === 'wrong') to.emit('data', Buffer.from('oops'));
  await expect(first).rejects.toThrow(failure === 'throw' ? 'write-failed' : failure === 'late' ? 'fixture-observation-timeout' : 'fixture-relay-byte-mismatch');
  await flush();
  to.emit('data', Buffer.from('same'));
  expect.soft(await second).toBe('fixture-link-closed');
  const third = send('same').catch((e: Error) => e.message);
  await flush(); to.emit('data', Buffer.from('same'));
  expect.soft(await third).toBe('fixture-link-closed');
  expect(write).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledTimes(2);
  expect(to.eventNames()).toEqual([]);
});
