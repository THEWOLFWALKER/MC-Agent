import { afterEach, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import type { Selection, SetupChild, SetupHost } from '../../src/launcher/player-contract.js';
import { createSetupController } from '../../src/launcher/player-controller.js';

const selection: Selection = { version: '26.1', auth: 'offline', username: 'Player_1', world: 'world-1', port: 35578, mode: 'inventory', approach: false };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
function fixture(overrides: Partial<SetupHost> = {}) {
  const exit = deferred<void>();
  const child: SetupChild = { url: 'http://127.0.0.1:31001', code: 'a'.repeat(40), exited: exit.promise, stop: vi.fn(async () => exit.resolve()) };
  const host: SetupHost = { port: selection.port, modelAvailable: false, prepare: vi.fn(() => 'internal-proof'), start: vi.fn(async () => child), ...overrides };
  const ctl = createSetupController(host);
  const preview = () => ctl.preview(selection).preview!.ticket;
  return { ctl, child, exit, host, preview };
}
afterEach(() => { vi.restoreAllMocks(); });

it('strictly validates pinned choices, limits and local identity before preflight', () => {
  const { ctl, host } = fixture();
  for (const patch of [{ version:'26.3' }, { auth:'online' }, { port:35577 }, { port:'35578' }, { username:'ab' }, { world:'..' }, { world:'/tmp' }, { approach:true }, { mode:'questions' }, { mode:'commission' }, { mode:'generic' }, { apiKey:'dummy' }]) {
    expect(() => ctl.preview({ ...selection, ...patch })).toThrow('setup-');
  }
  expect(host.prepare).not.toHaveBeenCalled();
  const permitted = fixture({modelAvailable:true}).ctl;
  expect(permitted.preview({...selection, mode:'commission', approach:true}).phase).toBe('preview');
  expect(() => permitted.preview({...selection, mode:'questions', approach:true})).toThrow();
  expect(permitted.status().phase).toBe('idle');
});

it('replaces and cancels tickets; rechecks the private source before any start', async () => {
  const { ctl, preview, host } = fixture();
  const a = preview(), b = preview();
  expect(a).toMatch(/^[a-f0-9]{48}$/); expect(a).not.toBe(b);
  await expect(ctl.start(a)).rejects.toThrow();
  expect(ctl.cancel(b).phase).toBe('idle');
  await expect(ctl.start(b)).rejects.toThrow();
  const c = preview(); vi.mocked(host.prepare).mockReturnValue('changed');
  await expect(ctl.start(c)).rejects.toThrow('setup-');
  await expect(ctl.start(c)).rejects.toThrow();
  expect(host.start).not.toHaveBeenCalled();
});

it.each(['wall','monotonic','rollback'])('rejects stale tickets under %s clock changes', async which => {
  const wall = vi.spyOn(Date,'now').mockReturnValue(1_000_000);
  const mono = vi.spyOn(performance,'now').mockReturnValue(100);
  const { ctl, host, preview } = fixture(); const ticket = preview();
  expect(ctl.status().preview?.expiresAt).toBe(1_060_000);
  if (which === 'monotonic') mono.mockReturnValue(60_100);
  else wall.mockReturnValue(which === 'wall' ? 1_060_000 : 999_999);
  await expect(ctl.start(ticket)).rejects.toThrow();
  expect(ctl.status().phase).toBe('idle'); expect(host.start).not.toHaveBeenCalled();
});

it('spends before startup, detaches caller data, and restores only the fixed selection', async () => {
  const { ctl, host, child } = fixture(); const input = { ...selection };
  const { ticket, selection: shown } = ctl.preview(input).preview!;
  shown.world = input.world = 'altered';
  const work = ctl.start(ticket);
  expect(ctl.status().phase).toBe('starting'); expect(() => ctl.preview(selection)).toThrow();
  await expect(ctl.start(ticket)).rejects.toThrow();
  const view = await work; expect(view.child?.code).toBe(child.code); view.saved!.world='other'; view.child!.code='bad';
  expect(ctl.status().child?.code).toBe(child.code);
  expect(host.start).toHaveBeenCalledExactlyOnceWith(selection, expect.any(AbortSignal));
  await Promise.all([ctl.stop(),ctl.stop()]); expect(child.stop).toHaveBeenCalledTimes(1);
  expect(ctl.status()).toEqual({port:selection.port, modelAvailable:false, phase:'idle', saved:selection});
  expect(() => ctl.preview(input)).toThrow(); expect(ctl.preview(selection).phase).toBe('preview');
});

it('revokes immediately and drains a late successful launch without exposing its code', async () => {
  const pending = deferred<SetupChild>(); const start = vi.fn((_s:Selection,_signal:AbortSignal) => pending.promise);
  const { ctl, preview, child } = fixture({start}); const work = ctl.start(preview());
  const stopping = ctl.stop(); expect(start.mock.calls[0]![1].aborted).toBe(true);
  expect(ctl.status().phase).toBe('stopping'); expect(ctl.status().child).toBeUndefined();
  pending.resolve(child); await expect(work).rejects.toThrow('setup-');
  expect((await stopping).phase).toBe('idle'); expect(child.stop).toHaveBeenCalledTimes(1);
});

it('latches blocked on unexpected child exit, including exit before the start result', async () => {
  for (const early of [true,false]) {
    const { ctl, preview, exit } = fixture(); const ticket = preview();
    if (early) { exit.resolve(); await expect(ctl.start(ticket)).rejects.toThrow(); }
    else { await ctl.start(ticket); exit.resolve(); await Promise.resolve(); }
    expect(ctl.status().phase).toBe('blocked'); expect(ctl.status().child).toBeUndefined();
    expect(preview).toThrow(); expect((await ctl.stop()).phase).toBe('blocked');
  }
});

it('does not relay private errors, invalid URLs, dirty state or unconfirmed shutdown as success', async () => {
  expect(fixture({blocked:true}).ctl.status().phase).toBe('blocked');
  expect(fixture({saved:{...selection,port:1234}}).ctl.status().phase).toBe('blocked');
  expect(fixture({prepare:()=>{throw Error('private');}}).preview).toThrow(/^setup-/);
  for (const stage of ['url','start','stop']) {
    const { child, ctl, host, preview } = fixture();
    if (stage==='url') child.url += '/?secret=private';
    if (stage==='start') vi.mocked(host.start).mockRejectedValue(Error('private'));
    const launch = ctl.start(preview());
    if (stage==='stop') { await launch; vi.mocked(child.stop).mockRejectedValue(Error('private')); await expect(ctl.stop()).rejects.toThrow(/^setup-/); }
    else await expect(launch).rejects.toThrow(/^setup-/);
    if (stage==='url') expect(child.stop).toHaveBeenCalledOnce();
    expect(ctl.status().phase).toBe('blocked'); expect(JSON.stringify(ctl.status())).not.toContain('private');
  }
});

it('does not relabel a death immediately preceding stop as an owned clean shutdown', async () => {
  const { ctl, preview, exit } = fixture();
  await ctl.start(preview()); exit.resolve();
  await ctl.stop().catch(() => undefined);
  expect(ctl.status().phase).toBe('blocked');
});

it('will not launch when a read-only recheck crosses the deadline', async () => {
  let mono = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => mono);
  const { ctl, preview, host } = fixture({ prepare() { mono += 60_001; return 'constant'; } });
  await expect(ctl.start(preview())).rejects.toThrow();
  expect(host.start).not.toHaveBeenCalled();
});

it('withholds the start response when revoked before its promise settles', async () => {
  const { ctl, preview } = fixture();
  const starting = ctl.start(preview());
  await Promise.resolve(); await Promise.resolve();
  const stop = ctl.stop();
  await expect(starting).rejects.toThrow('setup-');
  expect((await stop).phase).toBe('idle');
});

it('does not accept inherited fields or read accessor-backed selections', () => {
  const { ctl, host } = fixture();
  expect(() => ctl.preview(Object.create(selection))).toThrow('setup-');
  expect(() => ctl.preview({...selection, get world(): string { throw Error('private'); }})).toThrow(/^setup-/);
  expect(host.prepare).not.toHaveBeenCalled();
});
