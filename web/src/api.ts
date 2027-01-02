export type FieldEvidence = { source?: string; observedAt?: number; expiresAt?: number; freshness?: string; available?: boolean; evidenceRef?: string };
export type Observation = {
  source?: string; freshness?: string; gap?: boolean; revision?: string; unknownCells?: number;
  fields?: Record<string, FieldEvidence>; error?: string; reason?: string; threeDimensional?: boolean; mode?: string;
};
export type BodyState = {
  context?: Record<string, unknown>;
  mode?: string; threeDimensional?: boolean; legacy2d?: boolean;
  x?: number; y?: number; z?: number; yaw?: number; pitch?: number;
  pose?: { x?: number; y?: number; z?: number; yaw?: number; pitch?: number };
  dimension?: string; revision?: string; freshness?: string; source?: string;
  gap?: boolean; supported?: boolean; observedAt?: number;
};
export type SessionInfo = { state?: string; clientState?: string; recoveryAttempts?: number; recoveryBudget?: number };
export type Status = {
  state?: string; paused?: boolean; stopping?: boolean; closed?: boolean;
  goal?: { goal_id?: string; text?: string; revision?: number; status?: string } | null;
  soleLoopbackGoal?: boolean;
  executions?: number;
  context?: Record<string, unknown>;
  position?: { x?: number; y?: number } | null;
  body?: BodyState;
  inventory?: number;
  ui?: string;
  observation?: Observation;
  session?: SessionInfo;
  gameInput?: { allowed: boolean; generation: number; reasons: string[] };
};
export type Goal = { goal_id: string; revision: number; status: string; text?: string; spec?: { text?: string }; updated_at?: string };
export type Execution = { execution_id: string; skill_id: string; status: string; outcome?: string; reason?: string; goal_id?: string; proposal_id?: string; context?: Status['context'] };
export type Effect = { effect_id: string; execution_id: string; status: string; intent?: unknown; evidence?: Record<string, unknown>; evidenceLevel?: string; context?: Status['context'] };
/** Bounded SQL page returned by /api/v1/effects (default 20, maximum 100). */
export type EffectPage = { items: Effect[]; truncated: boolean; nextCursor?: string; limit: number; cursor?: string; total?: number };
export type Place = {
  placeId?: string; place_id?: string; status: string;
  lastVerifiedAt?: string; last_verified_at?: string;
  payload?: unknown; context?: unknown; freshness?: string; fresh?: boolean; revision?: number;
};
export type Provider = { provider?: string; configured?: boolean; model?: string; networkEnabled?: boolean; transport?: string };
export type Capabilities = {
  profile?: string; provider?: Provider;
  bridge?: Record<string, unknown> & { limitations?: string[]; source?: string };
  skills?: string[] | boolean;
  inputsEnabled?: boolean;
  limitations?: string[];
};
export type Config = { provider?: Provider; profile?: string; pairing?: boolean; cliAccess?: string;
  workspaceHint?: true;
  playerInventory?: true;
  firstBag?: true;
  playerLandmark?: true;
  setupManaged?: true;
  playerCommission?: { provider: string; model: string; endpointHost: string; fixed?: never }
    | { fixed: true; provider?: never; model?: never; endpointHost?: never };
  playerReadonly?: { provider: string; model: string; endpointHost: string } };
export type EventRecord = { seq: string; eventId: string; kind: string; payload?: unknown; durable?: boolean };
export type EventRead = { events: EventRecord[]; gap: boolean; next: string; scannedCursor: string; availableFrom: string };
export type Snapshot = Omit<Status, 'executions'> & {
  capabilities?: Capabilities; goals?: Goal[]; executions?: Execution[]; effects?: Effect[];
  places?: Place[]; provider?: Provider; cursor?: string; gap?: boolean; windowed?: boolean;
  /** Scoped total; the legacy executions array is only a bounded page. */
  executionsTotal?: number;
};

export class ApiError extends Error {
  constructor(readonly code: string, readonly status: number, readonly body: unknown) {
    super(code);
    this.name = 'ApiError';
  }
}

let csrfToken: string | undefined;
// Never persist or return the fixed capability. The HTTP session alone is read-only.
let fixedGrant: string | undefined;
export const hasFixedGrant = () => !!fixedGrant && hasPairToken();
function fixedHeaders() {
  if (!fixedGrant || !hasPairToken()) throw new ApiError('pair-required', 401, undefined);
  return { 'x-fixed-token': fixedGrant };
}
// Unlike ordinary pairing, landmark authority never survives a document change.
let landmarkGrant: { token: string; scope?: string } | undefined;
let pairGeneration = 0;
export function commissionPair() {
  const round = pairGeneration;
  return () => hasPairToken() && round === pairGeneration;
}

export async function consultNote(signal: AbortSignal) {
  const current = commissionPair();
  if (!current() || !csrfToken || signal.aborted || fixedGrant || landmarkGrant) return;
  const requestId = `workspace-consult:${crypto.randomUUID()}`;
  const response = await fetch('/api/v1/commands', {
    method: 'POST', signal, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
    body: JSON.stringify({ requestId, command: 'workspace.consult', payload: {} }),
  });
  if (response.status !== 200) return;
  const body = await response.json();
  if (!current() || signal.aborted || !exact(body, ['requestId', 'command', 'state', 'payloadHash', 'result'])
    || body.requestId !== requestId || body.command !== 'workspace.consult' || body.state !== 'terminal'
    || !exact(body.result, ['activity'])) return;
  const activity: unknown = body.result.activity;
  if (activity === 'explore' || activity === 'gather' || activity === 'unspecified') return activity;
}
export function forgetLandmark() { pairGeneration++; landmarkGrant = undefined; }
export function hasLandmarkGrant() { return !!landmarkGrant && hasPairToken(); }
export function bindLandmark(scope: string) {
  if (!landmarkGrant || !hasPairToken() || !scope || (landmarkGrant.scope && scope !== landmarkGrant.scope)) {
    forgetLandmark(); return false;
  }
  landmarkGrant.scope = scope; return true;
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => {
  // The commission capture listener has already attempted its one cancellation.
  fixedGrant = undefined;
  forgetLandmark();
});
try { csrfToken = typeof sessionStorage === 'undefined' ? undefined : sessionStorage.getItem('furevercraft.csrf') ?? undefined; } catch { csrfToken = undefined; }
export const isAuthError = (error: unknown) => error instanceof ApiError && (error.status === 401 || error.code === 'origin-required');

/** Pairing keeps the CSRF token in sessionStorage; the session itself is an HttpOnly cookie. */
export async function pair(code: string): Promise<{ expiresInMs?: number }> {
  fixedGrant = undefined;
  forgetLandmark();
  const generation = pairGeneration;
  csrfToken = undefined;
  try { sessionStorage.removeItem('furevercraft.csrf'); } catch { /* unavailable */ }
  const signal = AbortSignal.timeout(10000);
  const response = await fetch('/api/v1/pair', {
    signal, redirect: 'error', cache: 'no-store',
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
  });
  const body = await response.json().catch(() => ({})) as { paired?: unknown; csrfToken?: string; landmarkToken?: unknown; fixedToken?: unknown; expiresInMs?: number; error?: { code?: string } };
  if (generation !== pairGeneration) throw Error('pair-superseded');
  signal.throwIfAborted();
  if (!response.ok) throw new ApiError(body?.error?.code ?? `http-${response.status}`, response.status, body);
  if (response.status !== 200 || body?.paired !== true || typeof body.csrfToken !== 'string' || !/^[a-f0-9]{48}$/.test(body.csrfToken)
    || !Number.isSafeInteger(body.expiresInMs) || !(body.expiresInMs! > 0)
    || Object.keys(body).some(key=>!['paired','csrfToken','expiresInMs','fixedToken','landmarkToken'].includes(key))) throw Error('pair-unconfirmed');
  csrfToken = body.csrfToken;
  pairGeneration++;
  fixedGrant = !Object.hasOwn(body,'landmarkToken') && typeof body.fixedToken === 'string' && /^[a-f0-9]{48}$/.test(body.fixedToken)
    && body.fixedToken !== csrfToken && (typeof window === 'undefined' || !window.opener) ? body.fixedToken : undefined;
  landmarkGrant = !Object.hasOwn(body,'fixedToken') && typeof body.landmarkToken === 'string' && /^[a-f0-9]{48}$/.test(body.landmarkToken)
    && body.landmarkToken !== csrfToken && (typeof window === 'undefined' || !window.opener) ? { token: body.landmarkToken } : undefined;
  try { sessionStorage.setItem('furevercraft.csrf', body.csrfToken); } catch { /* storage may be disabled */ }
  return { expiresInMs: body.expiresInMs };
}

const json = async <T>(response: Response): Promise<T> => {
  // Only the error envelope is optional. A cancelled or partial 2xx body
  // must not turn into an apparently successful empty object.
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => undefined);
  throw new ApiError(body?.error?.code ?? `http-${response.status}`, response.status, body);
};

export const inventoryProfile = 'minecraft-26.1-candidate';
export type InventoryItem = { item: string; count: number };
const inventoryFields = ['serverProfileId', 'accountId', 'worldGenerationId', 'dimension', 'connectionEpoch', 'bodyEpoch'];

export function inventoryScope(context?: Status['context']): string | undefined {
  if (context?.serverProfileId !== inventoryProfile) return;
  const identity = inventoryFields.map(field => context[field]);
  if (identity.every(id => typeof id === 'string' && id.trim() && !id.includes('[REDACTED]'))) return JSON.stringify(identity);
}

export function inventoryResynced(scope: string | undefined, status: Status, profile?: string): boolean {
  return !!scope && profile === inventoryProfile && inventoryScope(status.context) === scope && !!inventoryKey(status);
}

export function currentPlayer(status?: Status): string | undefined {
  const c = status?.context, frame = status?.observation;
  if (c?.serverProfileId !== inventoryProfile || status?.state !== 'running' || status.session?.state !== 'running'
    || (status.session.clientState !== undefined && status.session.clientState !== 'ready')
    || status.paused !== false || status.stopping !== false || status.closed
    || frame?.source !== 'observed-server' || frame.freshness !== 'current' || frame.gap !== false || frame.error
    || frame.threeDimensional !== true || frame.mode !== '3d'
    || typeof frame.revision !== 'string' || !frame.revision.trim() || frame.revision === 'unknown') return;
  const scope = inventoryScope(c);
  if (!scope) return;
  const body = status.body;
  if (body !== undefined && (!body || body.source !== frame.source || body.freshness !== frame.freshness || body.gap !== false
    || body.revision !== frame.revision || body.dimension !== c.dimension || body.mode !== '3d' || body.threeDimensional !== true
    || inventoryScope(body.context) !== scope)) return;
  return scope;
}

/** The local inventory view additionally checks the total across frames. */
export function inventoryKey(status?: Status): string | undefined {
  const scope = currentPlayer(status), total = status?.inventory;
  if (scope && typeof total === 'number' && Number.isInteger(total) && total >= 0 && total <= 41 * 64) return `${scope}:${total}`;
}

export function inventoryItems(response: unknown, currentKey?: string): InventoryItem[] | undefined {
  return inventorySnapshot(response,currentKey,false)?.items;
}

const positiveDecimal = (value:unknown): value is string => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);

// Inventory-only evidence. Never supply this as a current observation to other consumers.
export function firstBagKey(status?: Status): string | undefined {
  if (!status || Object.hasOwn(status,'bagRead')) return;
  return inventoryKey(status) ?? uncertainBagKey(status);
}

function uncertainBagKey(status:Status): string | undefined {
  const scope = inventoryScope(status.context);
  if (!scope) return;
  const frame = status.observation, body = status.body;
  if (Object.hasOwn(status,'inventory') || status.state !== 'running' || status.closed || status.paused !== false || status.stopping !== false
      || status.session?.state !== 'running' || (status.session.clientState !== undefined && status.session.clientState !== 'ready')
      || !frame || frame.error !== undefined || !body || body.dimension !== status.context?.dimension || inventoryScope(body.context) !== scope
      || body.legacy2d === true || [frame,body].some(part => part.source !== 'observed-server' || part.freshness !== 'unknown'
        || part.gap !== true || part.revision !== 'unknown' || part.mode !== '3d' || part.threeDimensional !== true)) return;
  return `${scope}:unknown`;
}

// Only a manually requested, paired response can yield this local notice.
export const expiredBag = Symbol('expired-bag');
export const equipmentSlots = ['head','chest','legs','feet','offhand'] as const;
export type InventorySnapshot = {
  items: InventoryItem[];
  equipment?: Record<typeof equipmentSlots[number],InventoryItem | null>;
  vitals?: { health: 20; food: number };
  effectCount?: number;
  injuryLease?: number;
};
export function inventorySnapshot(response: unknown, currentKey: string | undefined, dedicated: boolean, managed = false, minimumRevision?: string): InventorySnapshot | undefined {
  if (!response || typeof response !== 'object' || !currentKey) return;
  const status = response as Status & { inventoryView?: Record<string, unknown>; bagRead?: Record<string,unknown> };
  const view = status.inventoryView;
  const bag = status.bagRead;
  const injured = Object.hasOwn(status,'bagRead');
  if (injured) {
    if (!dedicated || !managed || minimumRevision !== 'unknown' || uncertainBagKey(status) !== currentKey
      || !bag || !exact(bag,['kind','revision','total','remainingMs']) || bag.kind !== 'injured' || !positiveDecimal(bag.revision)
      || typeof bag.remainingMs !== 'number' || !Number.isSafeInteger(bag.remainingMs) || bag.remainingMs < 1 || bag.remainingMs > 10000) return;
  } else {
    if (inventoryKey(status) !== currentKey) return;
    const revision = status.observation?.revision;
    if (positiveDecimal(minimumRevision) && (!positiveDecimal(revision) || revision.length < minimumRevision.length
      || (revision.length === minimumRevision.length && revision < minimumRevision))) return;
  }
  if (view?.state !== 'complete' || view.scope !== 'player-5-45'
    || view.revision !== (injured ? bag?.revision : status.observation?.revision)
    || !Array.isArray(view.items) || view.items.length > 41) return;
  const withSlots = dedicated === true && Object.hasOwn(view,'equipment');
  if (injured && !withSlots) return;
  const healthyRead = !injured && withSlots && managed === true;
  const withVitals = healthyRead && Object.hasOwn(view,'vitals');
  const withEffects = healthyRead && Object.hasOwn(view,'effectCount');
  if (!exact(view,['state','scope','revision','items',...(withSlots ? ['equipment'] : []),
    ...(withVitals ? ['vitals'] : []),...(withEffects ? ['effectCount'] : [])])) return;
  const items: InventoryItem[] = [], seen = new Set<string>();
  let total = 0, slots = 0;
  for (const row of view.items) {
    if (!exact(row,['item','count'])) return;
    const { item, count } = row;
    if (typeof item !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(item) || seen.has(item)
      || !Number.isSafeInteger(count) || count < 1 || count > 41 * 64) return;
    seen.add(item);
    total += count;
    slots += Math.ceil(count / 64);
    items.push({ item, count });
  }
  if (total !== (injured ? bag?.total : status.inventory) || slots > 41) return;
  if (!withSlots) return { items };
  if (!exact(view.equipment,[...equipmentSlots])) return;
  const equipment: NonNullable<InventorySnapshot['equipment']> = { head:null, chest:null, legs:null, feet:null, offhand:null };
  const remaining = new Map(items.map(row => [row.item,row.count]));
  for (const slot of equipmentSlots) {
    const row = (view.equipment as Record<string,unknown>)[slot];
    if (row === null) continue;
    if (!exact(row,['item','count'])) return;
    const {item,count} = row as InventoryItem;
    const available = remaining.get(item);
    if (available === undefined || !Number.isSafeInteger(count) || count < 1 || count > 64 || count > available) return;
    remaining.set(item,available-count);
    equipment[slot] = { item,count };
  }
  // A partially filled equipment slot cannot share its capacity with a bag stack.
  if ([...remaining.values()].reduce((n,count) => n + Math.ceil(count / 64),0) > 36) return;
  if (injured) return { items,equipment,injuryLease:bag!.remainingMs as number };
  const snapshot: InventorySnapshot = { items,equipment };
  if (withEffects) {
    const count = view.effectCount;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 64) return;
    snapshot.effectCount = count;
  }
  if (!withVitals) return snapshot;
  if (!exact(view.vitals,['health','food'])) return;
  const {health,food} = view.vitals as Record<string,unknown>;
  if (health !== 20 || typeof food !== 'number' || !Number.isSafeInteger(food) || food < 12 || food > 20) return;
  return { ...snapshot,vitals:{health,food} };
}

export const playerModel = 'deepseek-v4.1-flash-1214';
export function hasPairToken(): boolean {
  try {
    return typeof csrfToken === 'string' && !!csrfToken.trim() && sessionStorage.getItem('furevercraft.csrf') === csrfToken;
  } catch { return false; }
}
export const validQuestion = (value: string) => !!value.trim() && new TextEncoder().encode(value.trim()).length <= 1024;

export function questionScope(status?: Status, caps?: Capabilities, provider?: Provider, config?: Config) {
  if (config?.playerCommission !== undefined) return;
  const mode = config?.playerReadonly;
  if (mode?.provider !== 'openai' || mode.model !== playerModel || mode.endpointHost !== 'laneai.dev'
    || config?.pairing !== true || config.profile !== inventoryProfile || caps?.profile !== inventoryProfile
    || caps.inputsEnabled !== false || status?.gameInput?.allowed || provider?.configured !== false
    || provider.networkEnabled !== false || [provider, caps.provider, config.provider].some(p => p !== undefined &&
      (p?.configured !== false || p.networkEnabled !== false || (p.transport !== undefined && p.transport !== 'unavailable')))) return;
  return currentPlayer(status);
}

export type PlayerAnswer = { state: 'answered'; text: string; reads: ('inventory' | 'world')[]; requests: number };
export function playerAnswer(value: unknown): PlayerAnswer | undefined {
  const result = value as PlayerAnswer;
  if (result?.state !== 'answered' || typeof result.text !== 'string' || !result.text.trim()
    || new TextEncoder().encode(result.text).length > 2048 || !Array.isArray(result.reads)
    || result.reads.length < 1 || result.reads.length > 2 || result.requests !== result.reads.length + 1
    || result.reads.some(read => read !== 'inventory' && read !== 'world')) return;
  return { state: 'answered', text: result.text, reads: result.reads, requests: result.requests };
}

type Cell = { x: number; y: number; z: number };
export type CommissionPlan = { block: 'dirt' | 'grass_block'; target: Cell; from: Cell; stand: Cell; dirtBefore: number };
export type CommissionPreview = { state: 'preview'; requestId: string; previewId: string; expiresAt: number; plan: CommissionPlan };
const checkpoints = ['preflight', 'transport-unconfirmed', 'response-invalid', 'revoked', 'inspection', 'action-unconfirmed'] as const;
export type CommissionRecord = { state: 'ready' | 'pending' | 'declined' | 'no-target' | 'unknown' | 'observed' | 'unavailable'; requestId?: string; plan?: CommissionPlan; checkpoint?: typeof checkpoints[number] };

const uuid = (id: unknown) => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id);
const exact = (value: unknown, keys: string[]) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function commissionPlan(plan: CommissionPlan) {
  if (!exact(plan, ['block', 'target', 'from', 'stand', 'dirtBefore']) || !['dirt', 'grass_block'].includes(plan.block)
    || !Number.isSafeInteger(plan.dirtBefore) || plan.dirtBefore < 0 || plan.dirtBefore >= 41 * 64) return false;
  const { target, from, stand } = plan;
  if (![target, from, stand].every(cell => exact(cell, ['x', 'y', 'z']) && Object.values(cell).every(Number.isSafeInteger))
    || [from, stand].some(cell => cell.x === target.x && cell.z === target.z)) return false;
  const distance = Math.abs(from.x - stand.x) + Math.abs(from.z - stand.z);
  const dx = Math.abs(target.x - stand.x), dz = Math.abs(target.z - stand.z), dy = target.y - stand.y;
  if (dy !== 0 && dy !== 1) return false;
  // Only an in-place dig may be diagonal, and only at foot level. Actual
  // exposure, footing and sight lines remain the local skill's responsibility.
  if (distance === 0) return from.y === stand.y && (dx + dz === 1 || (dy === 0 && dx === 1 && dz === 1));
  return distance === 1 && (from.y === stand.y || from.y - stand.y === 1) && dx + dz === 1;
}

export function commissionPreview(raw: unknown, requestId: string, now: number): CommissionPreview | undefined {
  const p = raw as CommissionPreview;
  if (exact(p, ['state', 'requestId', 'previewId', 'plan', 'expiresAt']) && p.state === 'preview'
    && uuid(p.requestId) && p.requestId === requestId && uuid(p.previewId) && p.previewId !== requestId && Number.isSafeInteger(p.expiresAt)
    && p.expiresAt > now && p.expiresAt <= now + 60000 && commissionPlan(p.plan)) return p;
}

export function commissionRecord(raw: unknown, expected?: string, phase?: 'proposal' | 'approval', fixed = false): CommissionRecord | undefined {
  const r = raw as CommissionRecord;
  if (r?.state !== 'unknown' || !Object.hasOwn(r, 'checkpoint')) return commissionReceipt(raw, expected, fixed);
  if (fixed && !['inspection','revoked','action-unconfirmed'].includes(r.checkpoint ?? '')) return;
  if (!uuid(r.requestId) || (expected && expected !== r.requestId) || !r.checkpoint || !checkpoints.includes(r.checkpoint)) return;
  // Revocation may retain a preview plan even when no approval was submitted.
  if (phase === 'proposal' && r.checkpoint === 'action-unconfirmed') return;
  if (phase === 'approval' && r.checkpoint !== 'action-unconfirmed' && !(r.checkpoint === 'revoked' && r.plan)) return;
  if (Object.hasOwn(r, 'plan')) {
    if (r.checkpoint !== 'action-unconfirmed' && r.checkpoint !== 'revoked') return;
    if (exact(r, ['state', 'requestId', 'plan', 'checkpoint']) && r.plan && commissionPlan(r.plan)) return r;
  } else if (r.checkpoint !== 'action-unconfirmed' && exact(r, ['state', 'requestId', 'checkpoint'])) return r;
}

// A POST response cannot convey GET-only diagnostic information.
export function commissionReceipt(raw: unknown, expected?: string, fixed = false): CommissionRecord | undefined {
  const r = raw as CommissionRecord;
  if (fixed && r?.state === 'declined') return;
  if (!expected && (r?.state === 'ready' || r?.state === 'unavailable') && exact(r, ['state'])) return r;
  if (!uuid(r?.requestId) || (expected && expected !== r.requestId)) return;
  if (!['pending', 'declined', 'no-target', 'unknown', 'observed'].includes(r.state)) return;
  if (r.state !== 'declined' && r.state !== 'no-target' && exact(r, ['state', 'requestId', 'plan']) && r.plan && commissionPlan(r.plan)) return r;
  if (r.state !== 'observed' && exact(r, ['state', 'requestId'])) return r;
}

type CommissionPost = { requestId: string; source: Record<string, unknown> } & (
  { path: 'propose'; question: string; fixed?: never } | { path: 'propose'; fixed: 'dirt-one'; question?: never }
  | { path: 'approve'; previewId: string; fixed?: 'dirt-one' } | { path: 'cancel'; fixed?: 'dirt-one' });

type LandmarkOp = 'save' | 'distance';
export type LandmarkResult = { state: 'saved' | 'empty' | 'unavailable' } | { state: 'distance'; blocks: number };

export function landmarkResult(op: LandmarkOp, raw: unknown): LandmarkResult {
  const r = raw as LandmarkResult;
  if (exact(r, ['state']) && r.state === (op === 'save' ? 'saved' : 'empty')) return r;
  if (op === 'distance' && exact(r, ['state','blocks']) && r.state === 'distance' && Number.isFinite(r.blocks)
    && (r.blocks === 0 || r.blocks >= 1) && r.blocks <= Math.hypot(59999999,384,59999999)) return r;
  return { state: 'unavailable' };
}

// Page-local: a lost save response must not re-arm save on a reconnect.
export function landmarkLease() {
  let permission: string | undefined, current: AbortController | undefined, spent = false;
  return {
    get spent() { return spent; },
    allow(scope?: string) { permission = current ? undefined : scope; },
    take(op: LandmarkOp, scope: string) {
      const confirmed = scope && permission === scope;
      permission = undefined;
      if (!confirmed || current || (op === 'save' && spent)) return;
      if (op === 'save') spent = true;
      current = new AbortController();
      return current.signal;
    },
    finish(signal: AbortSignal) {
      if (signal !== current?.signal || signal.aborted) return false;
      current = undefined;
      return true;
    },
    clear() { permission = undefined; current?.abort(); current = undefined; },
  };
}

// Only the local error for this exact response can expose a passive hint.
// Defer even header inspection until after revocation and the original cancel.
export function proposalWindow() {
  const round = pairGeneration, wall = Date.now(), mono = performance.now();
  return () => {
    const elapsed = Date.now() - wall, duration = performance.now() - mono;
    return elapsed >= 0 && elapsed < 32000 && duration >= 0 && duration < 32000
      && hasPairToken() && round === pairGeneration;
  };
}
const proposalFailures = new WeakMap<ApiError, { id: string; fresh: () => boolean; signal: AbortSignal; response: Response }>();
export function proposalCheckpoint(error: unknown, requestId: string) {
  if (!(error instanceof ApiError)) return;
  const failure = proposalFailures.get(error);
  if (!failure) return;
  proposalFailures.delete(error);
  if (failure.id !== requestId || !failure.signal.aborted || !failure.fresh()) return;
  try {
    const value = failure.response.headers.get('X-Commission-Checkpoint');
    if (!failure.fresh()) return;
    if (value === 'preflight' || value === 'transport-unconfirmed' || value === 'response-invalid'
      || value === 'inspection' || value === 'revoked') return value;
  } catch { return; }
}

export const api = {
  landmark: async (op: LandmarkOp, source: Record<string, unknown>, signal: AbortSignal): Promise<LandmarkResult> => {
    const scope = inventoryScope(source), grant = landmarkGrant;
    if (!csrfToken || !grant || signal.aborted || !scope || source.dimension !== 'minecraft:overworld'
      || (op !== 'save' && op !== 'distance') || !bindLandmark(scope)) throw Error('landmark-unavailable');
    const context = Object.fromEntries(inventoryFields.map(field => [field, source[field]]));
    const combined = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
    const response = await fetch(`/api/v1/player-landmark/${op}`, {
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: combined,
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken, 'x-landmark-token': grant.token },
      body: JSON.stringify({ context, confirmSameSave: true }),
    });
    if ((response.status === 401 || response.status === 403) && landmarkGrant === grant) forgetLandmark();
    if (response.status !== 200) throw new ApiError('landmark-unavailable', response.status, undefined);
    const result = landmarkResult(op, await response.json());
    if (landmarkGrant !== grant || !hasPairToken() || combined.aborted) throw Error('landmark-unavailable');
    return result;
  },
  commission: async (signal?: AbortSignal, post?: CommissionPost): Promise<unknown> => {
    if (signal?.aborted) throw new ApiError('pair-required', 401, undefined);
    const init: RequestInit = { signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error' };
    if (post) {
      if (!csrfToken || !hasPairToken()) throw new ApiError('pair-required', 401, undefined);
      if (!inventoryScope(post.source) || !uuid(post.requestId)) throw Error('invalid-context');
      const context = Object.fromEntries(inventoryFields.map(field => [field, post.source[field]]));
      const fields = ['source', 'requestId', 'path'];
      if (post.fixed === 'dirt-one') fields.push('fixed');
      if (post.path === 'propose' && !post.fixed) fields.push('question');
      if (post.path === 'approve') fields.push('previewId');
      if (!exact(post,fields) || !['propose','approve','cancel'].includes(post.path)
        || (post.path === 'approve' && post.previewId === post.requestId)
        || (fixedGrant && !post.fixed)) throw Error('invalid-commission');
      const permission = post.path === 'propose' ? post.fixed ? { allowPreview: true } : { question: post.question, allowDisclosure: true }
        : post.path === 'approve' ? { previewId: post.previewId, allowAction: true } : {};
      init.method = 'POST';
      init.keepalive = post.path === 'cancel';
      init.headers = { 'content-type': 'application/json', 'x-csrf-token': csrfToken, ...(post.fixed ? fixedHeaders() : {}) };
      init.body = JSON.stringify({ requestId: post.requestId, context, fixed: post.fixed, ...permission });
    }
    const fresh = post?.path === 'propose' && !post.fixed ? proposalWindow() : undefined;
    const response = await fetch(`/api/v1/player-commission${post ? `/${post.path}` : ''}`, init);
    if (response.status !== 200) {
      const failure = new ApiError('commission-refused', response.status, undefined);
      if (post?.path === 'propose' && response.status === 503 && signal && !signal.aborted && fresh) {
        proposalFailures.set(failure, { id: post.requestId, fresh, signal, response });
      }
      throw failure;
    }
    return response.json();
  },
  askPlayer: async (question: string, source: Record<string, unknown>, signal: AbortSignal) => {
    if (!hasPairToken() || !csrfToken || !validQuestion(question) || !inventoryScope(source) || signal.aborted) throw Error('not-ready');
    const context = Object.fromEntries(inventoryFields.map(field => [field, source[field]]));
    const response = await fetch('/api/v1/player-readonly', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ requestId: crypto.randomUUID(), question: question.trim(), allowDisclosure: true, context }),
    });
    if (response.status !== 200) throw new ApiError('question-refused', response.status, undefined);
    return playerAnswer(await response.json());
  },
  inventory: async (signal: AbortSignal, uncertain = false, expectedKey?: string) => {
    const valid = uncertain ? commissionPair() : undefined;
    if (valid && !valid()) throw new ApiError('pair-required',401,undefined);
    const response = await fetch('/api/v1/status?view=inventory', {
      credentials: 'same-origin', cache: 'no-store', signal,
      ...(uncertain ? { mode:'same-origin' as const, redirect:'error' as const, headers:{'x-csrf-token':csrfToken!} } : {}),
    });
    const result = await json<unknown>(response);
    const expired = uncertain && response.status === 200 && expectedKey
      && response.headers.get('X-Bag-Read') === 'expired';
    if (valid && !valid()) throw new ApiError('pair-required',401,undefined);
    if (expired && result && typeof result === 'object' && !Object.hasOwn(result,'bagRead')
      && uncertainBagKey(result as Status) === expectedKey && 'inventoryView' in result
      && exact(result.inventoryView,['state']) && (result.inventoryView as {state:unknown}).state === 'unknown') return expiredBag;
    return result;
  },
  status: (signal?: AbortSignal) => fetch('/api/v1/status', { credentials: 'same-origin', signal }).then(r => json<Status>(r)),
  goals: (signal?: AbortSignal) => fetch('/api/v1/goals', { credentials: 'same-origin', signal }).then(r => json<Goal[]>(r)),
  executions: (signal?: AbortSignal) => fetch('/api/v1/executions', { credentials: 'same-origin', signal }).then(r => json<Execution[]>(r)),
  effects: (executionId?: string, limit?: number, cursor?: string, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (executionId) params.set('executionId', executionId);
    if (limit !== undefined) params.set('limit', String(limit));
    if (cursor) params.set('cursor', cursor);
    const query = params.toString();
    return fetch(`/api/v1/effects${query ? `?${query}` : ''}`, { credentials: 'same-origin', signal }).then(r => json<EffectPage>(r));
  },
  places: (signal?: AbortSignal) => fetch('/api/v1/places', { credentials: 'same-origin', signal }).then(r => json<Place[]>(r)),
  capabilities: (signal?: AbortSignal) => fetch('/api/v1/capabilities', { credentials: 'same-origin', signal }).then(r => json<Capabilities>(r)),
  provider: (signal?: AbortSignal) => fetch('/api/v1/provider', { credentials: 'same-origin', signal }).then(r => json<Provider>(r)),
  config: (signal?: AbortSignal) => fetch('/api/v1/config', { credentials: 'same-origin', signal }).then(r => json<Config>(r)),
  events: (cursor = '0', limit = 50) => fetch(`/api/v1/events?cursor=${encodeURIComponent(cursor)}&limit=${limit}`, { credentials: 'same-origin' }).then(r => json<EventRead>(r)),
  command: async (command: string, payload: Record<string, unknown>, expectedRevision?: number, fixed = false) => {
    if ((fixedGrant && !fixed) || (fixed && !['pause','resume'].includes(command))) throw Error('invalid-command');
    const requestId = `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const response = await fetch('/api/v1/commands', {
      method: 'POST',
      // A timeout only retires the local wait. The server may already have sent it.
      ...(command === 'chat' ? { signal: AbortSignal.timeout(10_000) } : {}),
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'content-type': 'application/json', ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}), ...(fixed ? fixedHeaders() : {}) },
      body: JSON.stringify({ requestId, command, payload, ...(expectedRevision === undefined ? {} : { expectedRevision }) }),
    });
    const body = await response.json().catch(() => ({}));
    return { requestId, status: response.status, body: body as Record<string, unknown> };
  },
};

import { acceptStreamCursor, parseStreamCursor } from '../../src/diagnostics/stream-cursor.js';

export type StreamState = 'connecting' | 'open' | 'closed' | 'error';
export type StreamHandlers = {
  onEvent: (event: EventRecord) => void;
  onState: (state: StreamState) => void;
  onSnapshot?: (snapshot: Snapshot, restarted: boolean) => void;
  onCursor?: (cursor: string) => void;
  onGap?: (gap: { reason?: string; cursor?: string; head?: string; availableFrom?: string; gap?: boolean }) => void;
};

export function subscribeEvents(handlers: StreamHandlers, cursor = '0'): () => void {
  const source = new EventSource(`/api/v1/events/stream?cursor=${encodeURIComponent(cursor)}`);
  let active = true;
  let current = cursor;
  const retired = new Set<string>();
  source.onopen = () => { if (active) handlers.onState('open'); };
  source.onerror = () => { if (active) handlers.onState('error'); };
  const push = (message: MessageEvent) => {
    const parsed = parseStreamCursor(message.lastEventId);
    if (!active || !parsed || !acceptStreamCursor(current, message.lastEventId)) return;
    try {
      const payload = JSON.parse(message.data);
      current = message.lastEventId;
      handlers.onCursor?.(current);
      handlers.onEvent({ seq: parsed.seq, eventId: current, kind: message.type, payload, durable: true });
    } catch { /* ignore malformed frames; the next snapshot repairs state */ }
  };
  source.addEventListener('snapshot', (message: MessageEvent) => {
    if (!active) return;
    try {
      const snapshot = JSON.parse(message.data) as Snapshot;
      const next = parseStreamCursor(message.lastEventId);
      const oldBoot = parseStreamCursor(current)?.boot;
      if (!next || next.seq !== snapshot.cursor || (next.boot && retired.has(next.boot)) || !acceptStreamCursor(current, message.lastEventId, true, snapshot.gap === true)) return;
      const restarted = !!oldBoot && oldBoot !== next.boot;
      if (restarted) retired.add(oldBoot);
      current = message.lastEventId;
      handlers.onCursor?.(current);
      handlers.onSnapshot?.(snapshot, restarted);
    } catch { /* ignore malformed snapshot */ }
  });
  source.addEventListener('gap', (message: MessageEvent) => {
    if (!active) return;
    try { handlers.onGap?.(JSON.parse(message.data) as { reason?: string; cursor?: string; head?: string; availableFrom?: string; gap?: boolean }); } catch { /* ignore */ }
  });
  source.onmessage = push as (message: MessageEvent) => void;
  for (const kind of [
    'control.goal.set', 'control.goal.revise', 'control.message', 'control.chat', 'control.pause', 'control.resume',
    'control.recover', 'control.stop', 'control.cancel', 'control.save', 'control.quit',
    'runtime.pausing', 'runtime.stopping', 'runtime.shutdown-requested', 'runtime.recovered', 'runtime.recovery_failed',
    'tool.start_skill', 'tool.send_chat', 'tool.cancel_execution',
  ]) source.addEventListener(kind, push as EventListener);
  return () => { active = false; source.close(); };
}
