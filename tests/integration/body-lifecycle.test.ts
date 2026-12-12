import { describe, expect, it } from 'vitest';
import { BodyLifecycleController } from '../../src/launcher/runtime.js';
import { CuaOwner } from '../../src/cua/owner.js';

describe('offline body lifecycle', () => {
  it('protocol-bot starts without Java assets and external window is blocked', async () => {
    let starts = 0;
    const s = { state:'ready', start:async()=>{starts++;}, stop:async()=>{} } as never;
    const c = new BodyLifecycleController(s, new CuaOwner(), 'protocol-bot');
    expect((await c.start()).state).toBe('ready'); expect(starts).toBe(1);
    const w = new BodyLifecycleController(s, new CuaOwner(), 'client-window');
    expect((await w.start()).state).toBe('blocked-external'); expect(starts).toBe(1);
    await c.stop(); expect(c.status().state).toBe('offline'); expect(starts).toBe(1);
    let stopped = 0;
    const windowSession = { state:'ready', start:async()=>{}, stop:async()=>{stopped++;} } as never;
    const windowController = new BodyLifecycleController(windowSession, new CuaOwner(), 'client-window');
    await windowController.stop(); expect(stopped).toBe(0); expect(windowController.status().state).toBe('offline');
  });
});
