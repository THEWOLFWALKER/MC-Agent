import type { Selection, SetupView } from '../../../src/launcher/player-contract.js';
export type { Selection, SetupView };
export type Op = 'pair' | 'status' | 'preview' | 'cancel' | 'start' | 'stop';
const hex40 = /^[a-f0-9]{40}$/, hex48 = /^[a-f0-9]{48}$/;
const port = (p: number) => Number.isInteger(p) && p >= 1024 && p <= 65535;
export const validCode = (s: string) => hex40.test(s);
const validEntry = (v: SetupView) => !Object.hasOwn(v,'inventoryOnly') || (v.inventoryOnly === true && v.modelAvailable === false);
export function valid(s: Selection, v: SetupView) {
  return validEntry(v) && s?.auth === 'offline' && s.version === '26.1' && s.port === v.port && port(s.port)
    && (!v.inventoryOnly || (s.mode === 'inventory' && !Object.hasOwn(s,'landmark')))
    && typeof s.username === 'string' && /^[a-zA-Z0-9_]{3,16}$/.test(s.username)
    && typeof s.world === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(s.world) && !['.', '..'].includes(s.world)
    && (s.mode === 'inventory' || (v.modelAvailable === false && s.mode === 'fixed') || (v.modelAvailable && ['commission', 'questions'].includes(s.mode)))
    && typeof s.approach === 'boolean' && (!s.approach || s.mode === 'commission' || s.mode === 'fixed')
    && (Object.hasOwn(s,'landmark') ? s.mode==='inventory' && s.landmark===true && Object.keys(s).length===8 : Object.keys(s).length===7);
}
const same = (a: Selection, b: Selection) => (Object.keys(a) as (keyof Selection)[]).every(k => a[k] === b[k]);
export function parseView(v: SetupView, previous?: SetupView, requested?: Selection) {
  const {phase, saved, preview, child} = v;
  if (!validEntry(v) || (previous && previous.inventoryOnly !== v.inventoryOnly)
    || !['idle','preview','starting','running','stopping','blocked'].includes(phase) || !port(v.port)
    || typeof v.modelAvailable !== 'boolean' || (previous && (previous.port !== v.port || previous.modelAvailable !== v.modelAvailable))
    || (saved !== undefined && (!valid(saved, v) || saved.landmark !== undefined)) || (previous?.saved && (!saved || !same(previous.saved,saved)))
    || (phase === 'preview') !== !!preview || (phase === 'running') !== !!child) throw Error();
  if (preview && (!valid(preview.selection,v) || (saved && !same(saved,preview.selection))
    || !Number.isSafeInteger(preview.expiresAt) || typeof preview.ticket !== 'string' || !hex48.test(preview.ticket))) throw Error();
  if (requested && (!valid(requested,v) || !preview || !same(requested,preview.selection) || requested.landmark !== preview.selection.landmark || !!saved !== !!previous?.saved)) throw Error();
  if (child) {
    const match = typeof child.url === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(child.url);
    if (!saved || !match || !port(Number(match[1])) || child.url === location.origin || typeof child.code !== 'string'
      || !hex40.test(child.code) || (previous?.preview && !same(saved,previous.preview.selection))) throw Error();
  }
  return v;
}
// A preview can resolve after visibilitychange/pagehide. Keep only enough
// authority in this closure to attempt cancellation of that exact ticket once.
export function previewLease(session: string) {
  let ticket: string | undefined, hidden = false, spent = false;
  function hide() {
    hidden = true;
    if (!ticket || spent) return;
    spent = true;
    void post('cancel', {ticket}, session, true).catch(() => {});
  }
  return {
    hide,
    receive(value: string) {
      if (spent || ticket || !hex48.test(value)) return false;
      ticket = value;
      if (hidden) hide();
      return !hidden;
    },
    consume(value: string) {
      if (hidden || spent || value !== ticket) return false;
      spent = true; return true;
    },
  };
}
export async function post(op: Op, body: object, session: string, keepalive = false) {
  const response = await fetch(`/setup/v1/${op}`, {
    method:'POST', credentials:'omit', mode:'same-origin', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer',
    ...(op==='cancel' && keepalive && {keepalive:true}),
    headers: { 'content-type':'application/json', ...(op !== 'pair' && {'x-setup-session':session}) },
    body: JSON.stringify(body), signal:AbortSignal.timeout(35000),
  });
  if (op === 'pair') {
    // The wizard emits a single canonical ASCII object. Reject other 2xx,
    // duplicate keys, incomplete bodies and extra fields before using its grant.
    const raw = await response.text();
    if (response.status !== 200 || !/^\{"session":"[a-f0-9]{48}"\}$/.test(raw)) throw Error();
    return JSON.parse(raw);
  }
  const data = await response.json();
  if (!response.ok) throw Error(typeof data?.error === 'string' ? data.error : '');
  return data;
}
export function parseSession(data: { session: string }) {
  if (typeof data?.session !== 'string' || !hex48.test(data.session)) throw Error();
  return data.session;
}
