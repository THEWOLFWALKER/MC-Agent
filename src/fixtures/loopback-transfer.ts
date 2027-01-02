import type { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitFor(check: () => boolean, signal?: AbortSignal): Promise<void> {
  const deadline = performance.now() + 2_000;
  while (!check()) {
    if (performance.now() >= deadline) throw new Error('fixture-observation-timeout');
    await delay(5, undefined, { signal });
  }
}

const transfers = new WeakMap<Socket, Promise<void>>();
export function transfer(from: Socket, to: Socket, wire: Buffer, signal?: AbortSignal): Promise<void> {
  const previous = transfers.get(to) ?? Promise.resolve();
  const job = previous.catch(() => undefined).then(() => compareTransfer(from, to, wire, signal));
  transfers.set(to, job);
  return job.finally(() => { if (transfers.get(to) === job) transfers.delete(to); });
}

async function compareTransfer(from: Socket, to: Socket, wire: Buffer, signal?: AbortSignal): Promise<void> {
  const chunks: Buffer[] = [];
  let length = 0;
  const collect = (chunk: Buffer) => { chunks.push(chunk); length += chunk.length; };
  signal?.throwIfAborted();
  if (from.destroyed || to.destroyed) throw new Error('fixture-link-closed');
  to.on('data', collect);
  try {
    from.write(wire);
    // Once written, drain this transfer before the next writer observes the socket.
    await waitFor(() => length >= wire.length || from.destroyed || to.destroyed);
    if (!Buffer.concat(chunks).equals(wire)) throw new Error('fixture-relay-byte-mismatch');
  } catch (error) {
    // A late tail can match the next identical frame. Retire this socket pair
    // before the serial queue admits another writer, not in the caller's catch.
    from.destroy();
    to.destroy();
    throw error;
  } finally {
    to.off('data', collect);
  }
  signal?.throwIfAborted();
}
