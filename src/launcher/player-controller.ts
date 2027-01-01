import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import type { Selection, SetupChild, SetupChildView, SetupController, SetupHost, SetupView } from './player-contract.js';

const portSchema = z.number().int().min(1024).max(65535);
const choices = z.object({
  version: z.literal('26.1'), auth: z.literal('offline'), port: portSchema,
  username: z.string().regex(/^[a-zA-Z0-9_]{3,16}$/),
  world: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/).refine(v => v !== '.' && v !== '..'),
  mode: z.enum(['inventory', 'questions', 'commission', 'fixed']), approach: z.boolean(),
}).strict().refine(s => !s.approach || s.mode === 'commission' || s.mode === 'fixed');
const lifetime = 60_000;
type Pending = NonNullable<SetupView['preview']> & { source: string; wall: number; mono: number };
const failure = (code: string) => new Error(`setup-${code}`);

function profile({ landmark: _roundOnly, ...settings }: Selection) { return settings; }

function childView(child: SetupChild): SetupChildView {
  const { url, code } = child;
  const match = typeof url === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(url);
  if (!match || !portSchema.safeParse(Number(match[1])).success || typeof code !== 'string' || !/^[0-9a-f]{40}$/.test(code)) {
    throw failure('child-invalid');
  }
  return { url, code };
}

/** Single owner per setup server. The host owns durable interlocks and bounded child shutdown. */
export function createSetupController(host: SetupHost, inventoryOnly?: true): SetupController {
  if (inventoryOnly !== undefined && inventoryOnly !== true) throw failure('configuration-invalid');
  let port: number, modelAvailable: boolean;
  try { port = host.port; modelAvailable = host.modelAvailable; }
  catch { throw failure('configuration-invalid'); }
  if (!portSchema.safeParse(port).success || typeof modelAvailable !== 'boolean') throw failure('configuration-invalid');
  let saved: Selection | undefined;
  let phase: SetupView['phase'] = 'idle';
  let pending: Pending | undefined;
  let active: SetupChild | undefined;
  let visible: SetupChildView | undefined;
  let launch: { abort: AbortController; work: Promise<SetupChildView> } | undefined;
  let shutdown: Promise<SetupView> | undefined;
  let reason: string | undefined;

  function block(code: string) {
    phase = 'blocked'; reason = `setup-${code}`;
    if (inventoryOnly) saved = undefined;
    visible = undefined; active = undefined; pending = undefined;
  }
  function validate(input: unknown): Selection {
    let value: Selection;
    try {
      if (!input || typeof input !== 'object') throw failure('selection-invalid');
      if (inventoryOnly && Object.getPrototypeOf(input) !== Object.prototype) throw failure('selection-invalid');
      const fields = Object.getOwnPropertyDescriptors(input);
      const data = Object.create(null);
      for (const key of Reflect.ownKeys(fields)) {
        if (typeof key !== 'string' || !fields[key].enumerable || !('value' in fields[key])) throw failure('selection-invalid');
        data[key] = fields[key].value;
      }
      const enabled = Object.hasOwn(data, 'landmark');
      if (inventoryOnly && (data.mode !== 'inventory' || enabled || data.approach !== false)) throw failure('selection-invalid');
      if (enabled && (data.landmark !== true || data.mode !== 'inventory')) throw failure('selection-invalid');
      delete data.landmark;
      value = choices.parse(data);
      if (enabled) value.landmark = true;
    } catch { throw failure('selection-invalid'); }
    if (value.port !== port) throw failure('selection-invalid');
    if (value.mode === 'fixed' && modelAvailable) throw failure('selection-invalid');
    if (!modelAvailable && (value.mode === 'questions' || value.mode === 'commission')) throw failure('model-unavailable');
    if (saved && JSON.stringify(saved) !== JSON.stringify(profile(value))) throw failure('selection-locked');
    return value;
  }
  try {
    if (inventoryOnly && modelAvailable) throw failure('configuration-invalid');
    const prior = host.saved;
    if (prior !== undefined) {
      if (Object.hasOwn(prior, 'landmark')) throw failure('selection-invalid');
      saved = validate(prior);
    }
    if (host.blocked) block('state-uncertain');
  } catch { block('state-uncertain'); }

  // Validate the actual private source as well as the detached ticket. A
  // matching opaque host fingerprint alone cannot relax this entry policy.
  function checkInventory(selection: Selection) {
    if (host.blocked || host.port !== port || host.modelAvailable !== false) throw failure('source-changed');
    validate(selection);
    const prior = host.saved;
    if ((prior === undefined) !== (saved === undefined)) throw failure('source-changed');
    if (prior !== undefined && JSON.stringify(validate(prior)) !== JSON.stringify(selection)) throw failure('source-changed');
  }
  function prepare(selection: Selection) {
    try {
      if (inventoryOnly) checkInventory(selection);
      else if (host.blocked || host.port !== port || host.modelAvailable !== modelAvailable) throw failure('source-changed');
      const source = host.prepare({ ...selection });
      if (inventoryOnly) checkInventory(selection);
      if (typeof source === 'string' && source.length) return source;
    } catch { /* Never relay a host exception or an install path. */ }
    throw failure('preflight-failed');
  }
  function clearPreview() {
    if (phase === 'preview') { pending = undefined; phase = 'idle'; }
  }
  function current(p: Pending) {
    const wall = Date.now(), mono = performance.now();
    return p.wall <= wall && wall < p.expiresAt && p.mono <= mono && mono - p.mono < lifetime;
  }
  function status(): SetupView {
    if (pending && !current(pending)) clearPreview();
    return {
      phase, port, modelAvailable: inventoryOnly ? false : modelAvailable, ...(inventoryOnly && { inventoryOnly }),
      ...(saved && { saved: { ...saved } }), ...(reason && { reason }),
      ...(visible && { child: { ...visible } }),
      ...(pending && { preview: { selection: { ...pending.selection }, ticket: pending.ticket, expiresAt: pending.expiresAt } }),
    };
  }
  function preview(input: unknown) {
    clearPreview();
    if (phase !== 'idle') throw failure('unavailable');
    const selection = validate(input);
    const source = prepare(selection);
    const wall = Date.now();
    pending = { selection, source, wall, mono: performance.now(), expiresAt: wall + lifetime, ticket: randomBytes(24).toString('hex') };
    phase = 'preview';
    return status();
  }
  function consume(ticket: string) {
    if (!pending || pending.ticket !== ticket) throw failure('ticket-invalid');
    const p = pending;
    clearPreview();
    if (!current(p)) throw failure('ticket-invalid');
    return p;
  }
  function cancel(ticket: string) { consume(ticket); return status(); }

  async function open(selection: Selection, signal: AbortSignal) {
    let child: SetupChild | undefined;
    try {
      child = await host.start({ ...selection }, signal);
      active = child;
      const onExit = () => {
        if (active === child) block('child-exited');
      };
      void child.exited.then(onExit, onExit);
      const view = childView(child);
      // A host may return an already exited child. Observe that before publishing credentials.
      await Promise.resolve();
      if (active !== child) throw failure('child-exited');
      saved = profile(selection);
      return view;
    } catch {
      if (phase !== 'blocked') {
        block('start-uncertain');
        try { await child?.stop(); } catch { /* keep the interlock */ }
      }
      throw failure('start-uncertain');
    }
  }
  async function start(ticket: string) {
    const p = consume(ticket);
    if (prepare(p.selection) !== p.source || !current(p)) throw failure('source-changed');
    phase = 'starting';
    const abort = new AbortController();
    launch = { abort, work: open(p.selection, abort.signal) };
    try {
      const view = await launch.work;
      // stop() owns any late child; never deliver the stale pairing credential.
      if (abort.signal.aborted) throw failure('start-cancelled');
      if (!active) throw failure('child-exited');
      visible = view; phase = 'running';
      return status();
    } finally { launch = undefined; }
  }
  async function drain() {
    if (launch) {
      const { abort, work } = launch;
      abort.abort();
      try { await work; } catch { /* open distinguishes cancelled from uncertain */ }
    }
    // A queued exit preceding the stop request is never proof of an owned stop.
    await Promise.resolve();
    if (phase === 'blocked' || !active) throw failure('stop-uncertain');
    const child = active;
    active = undefined;
    try { await child.stop(); }
    catch { block('stop-uncertain'); throw failure('stop-uncertain'); }
    phase = 'idle';
    return status();
  }
  async function stop() {
    clearPreview();
    if (phase === 'idle' || phase === 'blocked') return status();
    if (shutdown) return shutdown;
    phase = 'stopping'; visible = undefined;
    shutdown = drain();
    try { return await shutdown; } finally { shutdown = undefined; }
  }
  return { status, preview, cancel, start, stop };
}
