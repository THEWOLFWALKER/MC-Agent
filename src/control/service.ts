import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RuntimeAssembly } from '../execution/factory.js';
import { matchesBridgeScope, type ClientBridgeCapabilities } from '../bridge/capabilities.js';
import type { BodyContext } from '../contracts/index.js';
import { canonicalScopeKey, resolveStableScope } from '../contracts/context.js';
import { redact } from '../diagnostics/redaction.js';
import { goalFieldAcceptable, goalIdLimit, goalTextLimit } from '../contracts/goal-intent.js';
import { collectDoctorReport, type DoctorOptions, type DoctorReport } from '../diagnostics/doctor.js';
import { bodyStateFromObservation, legacyBodyStateView, currentBodyObservation, observationInventory, planarInventory, type BodyStateView, type WorldObservation } from '../motor/contracts.js';
import { ProviderTurnIncomplete } from '../providers/session.js';
import { CheckpointTurnIncomplete } from '../agent/router.js';
import { OperatorObserve, OperatorGather } from './dto.js';
import { approvedMinecraft, firstBagReader, isCommissionBody, minecraftProfile, minecraftReady, minecraftBudget, minecraftBinding, minecraftInventory, minecraftVitals, minecraftEffectCount } from '../adapters/minecraft/candidate.js';
import { projectInventoryView, type InventoryView } from './inventory-view.js';
import { restoreCheckpoint } from '../providers/checkpoint.js';
import {
  CancelPayloadSchema, ChatPayloadSchema, CommandRequestSchema, GoalRevisePayloadSchema, GoalSetPayloadSchema,
  MessagePayloadSchema, WorkspaceConsultIdPrefix, WorkspaceConsultIdSchema, WorkspaceConsultPayloadSchema, WorkspaceConsultCancelPayloadSchema,
  type CommandRequest, type CommandResult, type ProviderMetadata,
} from './dto.js';

const canonicalize = (value: unknown): unknown => Array.isArray(value)
  ? value.map(canonicalize)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonicalize(v)]))
    : value;

export function canonicalPayloadHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

/**
 * Command receipts are scoped by the full stable body identity whenever it can be resolved,
 * so two accounts/worlds/dimensions cannot collide on the same client requestId. An
 * incomplete context keeps the historical readable prefix and appends whatever world and
 * dimension identity is available.
 */
export function commandScopeFor(context: Partial<BodyContext> | undefined): string {
  const resolved = resolveStableScope(context);
  if (resolved.status === 'resolved') return `control:${canonicalScopeKey(resolved.scope)}`;
  const parts = [`control:${context?.serverProfileId ?? 'unknown'}`];
  if (context?.accountId) parts.push(`account=${context.accountId}`);
  if (context?.worldGenerationId) parts.push(`world=${context.worldGenerationId}`);
  if (context?.dimension) parts.push(`dimension=${context.dimension}`);
  return parts.join(':');
}

/** Pre-v0.3 scope, kept read-only for receipts written by an earlier build. */
const legacyCommandScopeFor = (context: Partial<BodyContext> | undefined) => `control:${context?.serverProfileId ?? 'unknown'}${context?.accountId ? `:${context.accountId}` : ''}`;

const terminal = new Set(['succeeded', 'failed', 'canceled']);
/** Operator lifecycle commands must take effect even while paused; a replay after stop must not unpause. */
const lifecycleCommands = new Set<CommandRequest['command']>(['disarm', 'pause', 'resume', 'stop', 'quit']);

function checkGoalSize(id: string, text: string) {
  if (!goalFieldAcceptable(id, goalIdLimit)) throw new Error('goal-id-too-long');
  if (!goalFieldAcceptable(text, goalTextLimit)) throw new Error('goal-text-too-long');
}

export class ControlService {
  private paused = false;
  private checkpointInvalidationFailed = false;
  get modelCheckpointInvalidationFailed() { return this.checkpointInvalidationFailed; }
  private invalidateModelCheckpoints(key?: import('../persistence/store.js').TurnCheckpointKey): boolean {
    try { this.runtime.store.invalidateTurnCheckpoints(key); return true; }
    catch {
      this.checkpointInvalidationFailed = true;
      this.runtime.poisonModelCheckpointInterlock();
      return false;
    }
  }
  private workspaceNote?: { text: string; scopeKey: string; fence: string };
  private readonly workspaceIds = new Set<string>();
  private readonly workspaceCancelIds = new Set<string>();
  private readonly workspaceRuns = new Map<string, AbortController>();
  private pausesInFlight = 0;
  private get pausing() { return this.pausesInFlight > 0; }
  private stopping = false;
  private quitting = false;
  private attached?: RuntimeAssembly;
  /**
   * In-flight requestId claims. The value is the payload hash, so a concurrent reuse of the
   * same requestId can only be reported accepted/in-flight when it is truly the same command
   * (FEC-29); a different payload is a conflict even before a durable receipt exists.
   */
  private readonly inflight = new Map<string, string>();
  private commissionOnly = false;
  /** AgentLoop runs admitted by non-lifecycle commands; lifecycle commands wait on these only. */
  private readonly activeRuns = new Map<string, Promise<unknown>>();
  private closed = false;
  /** Receipt committer for the command currently executing; only the quit case needs it. */
  private committedClaimKey?: string;
  /** Aborts every AgentLoop run admitted through this service; replaced after each pause/stop. */
  private abortController = new AbortController();
  private messageGeneration = new AbortController();
  constructor(runtime?: RuntimeAssembly, private readonly providerMetadataSource: ProviderMetadata | (() => ProviderMetadata) = { provider: 'unknown', configured: true, transport: 'unknown' }) {
    if (runtime) this.attach(runtime);
  }
  attach(runtime: RuntimeAssembly) {
    const commission = isCommissionBody(runtime.bridge);
    if (this.commissionOnly || commission && (this.attached || runtime.control !== this)) throw new Error('player-commission-control-required');
    this.commissionOnly = commission;
    this.attached = runtime;
  }
  private get runtime(): RuntimeAssembly { if (!this.attached) throw new Error('control-not-attached'); return this.attached; }
  get pausedValue() { return this.paused; }
  get stoppingValue() { return this.stopping; }
  get quittingValue() { return this.quitting; }
  get closedValue() { return this.closed; }
  get abortSignal(): AbortSignal { return this.abortController.signal; }

  /** Abort the current run generation; later admitted runs use a fresh, unaborted signal. */
  private abortActive() { if (!this.abortController.signal.aborted) this.abortController.abort(); this.abortController = new AbortController(); }

  private activeExcept(claimKey: string): Promise<unknown>[] {
    return [...this.activeRuns].filter(([id]) => id !== claimKey).map(([, work]) => work);
  }

  private async settled(promises: Promise<unknown>[], timeoutMs = 2000): Promise<boolean> {
    if (!promises.length) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const complete = await Promise.race([Promise.allSettled(promises).then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); })]);
    if (timer) clearTimeout(timer);
    return complete;
  }

  /** Used by Runtime.close too, so direct shutdown cannot leave the control API writable. */
  beginShutdown(): void {
    this.workspaceNote = undefined;
    this.abortActive(); this.closed = true; this.quitting = true; this.stopping = true; this.paused = true;
  }

  /**
   * Public body state. An attached 3D adapter is authoritative; without one the
   * state is explicitly legacy-2d and planar x/y is never promoted to a 3D pose.
   */
  private peekBody(): WorldObservation | undefined {
    if (!this.runtime.observationAvailable()) return undefined;
    const adapter = this.runtime.bodyAdapter;
    try {
      const sample = adapter?.peek?.();
      if (adapter && sample && currentBodyObservation(sample, adapter, this.runtime.bridge.context, true)) return sample;
    } catch { /* Observation is unavailable. */ }
    return undefined;
  }

  private bodyState(snapshot?: ReturnType<ClientBridgeCapabilities['snapshot']>, observation?: WorldObservation): BodyStateView | undefined {
    const adapter = this.runtime.bodyAdapter;
    if (adapter) {
      if (observation) return bodyStateFromObservation(observation);
      // Attached but no synchronous view: report the boundary rather than a legacy fallback.
      return {
        mode: '3d', threeDimensional: true, legacy2d: false,
        dimension: this.runtime.bridge.context.dimension, revision: 'unknown', freshness: 'unknown',
        source: adapter.source, gap: true, context: { ...this.runtime.bridge.context },
      };
    }
    return snapshot && legacyBodyStateView(snapshot);
  }

  private inventoryView(frame: WorldObservation | undefined, total: number | undefined, equipmentOwner?: RuntimeAssembly): InventoryView {
    const { runtimeProfile, session, bodyAdapter, bridge } = this.runtime;
    if (runtimeProfile !== minecraftProfile || this.paused || this.pausing || this.stopping || session.state !== 'running'
      || !bodyAdapter || !frame || frame.source !== 'observed-server' || total === undefined) return { state: 'unknown' };
    try {
      if (equipmentOwner && (equipmentOwner !== this.attached || equipmentOwner.control !== this || this.commissionOnly
        || !equipmentOwner.ownership?.held || equipmentOwner.providerSession || equipmentOwner.loop.providerSession
        || equipmentOwner.canonicalProviderPath !== false || equipmentOwner.providerMetadata.configured !== false
        || equipmentOwner.providerMetadata.networkEnabled !== false || equipmentOwner.providerMetadata.transport !== 'unavailable'
        || bodyAdapter.digBlock || equipmentOwner.inputsEnabled !== false)) return { state: 'unknown' };
      // peekBody already gated this exact sample on observationAvailable. Do not peek again
      // or promote a diagnostic-only stamp to a verified candidate observation.
      if (!approvedMinecraft(bridge, bodyAdapter) || !minecraftReady(bridge) || !currentBodyObservation(frame, bodyAdapter, bridge.context, false)
        || !minecraftBinding(frame, bodyAdapter, bridge.context)) return { state: 'unknown' };
      const projected = projectInventoryView(frame.revision, total, minecraftInventory(frame), equipmentOwner !== undefined);
      if (equipmentOwner && projected.state === 'complete' && projected.equipment) {
        const vitals = minecraftVitals(frame);
        if (vitals) projected.vitals = { health: vitals.health, food: vitals.food };
        const count = minecraftEffectCount(frame);
        if (count !== undefined) projected.effectCount = count;
      }
      return projected;
    } catch { return { state: 'unknown' }; }
  }

  /** Separate evidence, never a replacement for world readiness. Only the
   * dedicated worker's own adapter can back this read. */
  private bagReader(owner: RuntimeAssembly) {
    const adapter = owner.bodyAdapter;
    if (this.attached !== owner || owner.control !== this || this.commissionOnly || this.paused || this.pausing || this.stopping
      || this.closed || this.quitting || owner.session.state !== 'running' || owner.sessionSupervisor.managed || owner.bridgeService
      || !owner.ownership?.held || owner.runtimeProfile !== minecraftProfile || !adapter || adapter.digBlock || owner.inputsEnabled !== false
      || owner.providerSession || owner.loop.providerSession || owner.canonicalProviderPath !== false || owner.providerMetadata.configured !== false
      || owner.providerMetadata.networkEnabled !== false || owner.providerMetadata.transport !== 'unavailable'
      || owner.dependencies.body !== owner.bridge || owner.dependencies.bodyAdapter !== adapter || owner.dependencies.store !== owner.store
      || !approvedMinecraft(owner.bridge, adapter)) return;
    return firstBagReader(owner.bridge,adapter);
  }

  bindFirstBag(owner: RuntimeAssembly): boolean {
    try {
      const frame = this.peekBody();
      if (!frame || !minecraftBinding(frame,owner.bodyAdapter,owner.bridge.context)) return false;
      const initial = this.bagReader(owner)?.();
      return initial?.kind === 'normal' && initial.revision === frame.revision;
    } catch { return false; }
  }

  firstBagStatus(owner: RuntimeAssembly, pairedHealthy: boolean, receipt?: (id: symbol, expired: boolean) => void) {
    const status = this.status('inventory',owner);
    // Keep ordinary inventory entirely independent of the narrow exception.
    if (!pairedHealthy || status.inventoryView?.state !== 'unknown' || status.state !== 'running'
      || status.observation.freshness !== 'unknown' || status.observation.gap !== true || status.inventory !== undefined
      || minecraftReady(owner.bridge)) return status;
    const reader = this.bagReader(owner);
    const proof = reader?.();
    if (!reader || proof?.kind !== 'injured') {
      const id = reader?.injuryReceipt(true);
      if (!proof && id && reader === this.bagReader(owner)) receipt?.(id, true);
      return status;
    }
    const {kind,revision,slots} = proof;
    const total = slots.reduce((sum,item)=>sum+item.count,0);
    const inventoryView = projectInventoryView(revision,total,slots,true);
    if (inventoryView.state !== 'complete' || reader !== this.bagReader(owner)) return status;
    const end = reader();
    if (end?.kind !== kind || end.stamp !== proof.stamp || end.revision !== revision || end.remainingMs < 1) return status;
    const id = reader.injuryReceipt(false);
    if (id) receipt?.(id, false);
    return { ...status, inventoryView, bagRead:{kind,revision,total,remainingMs:end.remainingMs} };
  }

  status(view?: 'inventory', equipmentOwner?: RuntimeAssembly) {
    const optional: { closed?: true; inventoryView?: InventoryView } = view === 'inventory' ? { inventoryView: { state: 'unknown' } } : {};
    // After a quit the store is closed; the control surface must still report the stopped state
    // instead of throwing on every status read until the caller shuts the server down.
    if (this.closed) return { ...optional, state: 'closed', paused: this.paused, stopping: true, closed: true, goal: null, executions: 0, context: { ...this.runtime.bridge.context }, body: this.bodyState(), observation: { source: 'unknown', freshness: 'unknown', gap: true, reason: 'runtime-closed' }, session: { state: 'closed', recoveryAttempts: 0, recoveryBudget: 0 }, position: undefined, inventory: undefined, ui: undefined };
    const read = this.stableScopeRead();
    const goal = read ? this.runtime.store.currentGoalForScope(read) : undefined;
    const bridge = this.runtime.bridgeService?.status();
    const base = {
      ...optional,
      paused: this.paused,
      stopping: this.stopping,
      goal,
      // The goal list is paginated and can lead with a paused row. Only the
      // offline fixture may attach this same-read, whole-scope display hint.
      ...(this.runtime.runtimeProfile === 'simulated' && this.runtime.bridge.context.serverProfileId === 'loopback-player'
        && read && goal?.status === 'active' && this.runtime.store.countGoals(read.scopeKey) === 1
        ? { soleLoopbackGoal: true } : {}),
      executions: read ? this.runtime.store.countExecutions(read.scopeKey) : undefined,
      context: { ...this.runtime.bridge.context },
      ...(bridge ? { gameInput: bridge.control, bridgeStatus: { state: bridge.state, observer: bridge.observer,
        ...(this.runtime.runtimeProfile === 'client-offline' ? { helper: bridge.helper } : {}) } } : {}),
      session: {
        state: this.runtime.session.state,
        ...(this.runtime.sessionSupervisor.managed ? { clientState: this.runtime.sessionSupervisor.state,
          clientRecoveryAttempts: this.runtime.sessionSupervisor.retryCount } : {}),
        recoveryAttempts: this.runtime.session.recoveryAttempts,
        recoveryBudget: this.runtime.session.recoveryBudget,
      },
    };
    const adapter = this.runtime.bodyAdapter;
    let snapshot: ReturnType<typeof this.runtime.bridge.snapshot> | undefined;
    let observationError: string | undefined;
    // A 3D body must not depend on the legacy bridge snapshot. Reading it in parallel
    // could fail the whole status or leak a second (planar) world into the UI.
    if (!adapter && this.runtime.observationAvailable()) {
      try { snapshot = this.runtime.bridge.snapshot(); }
      catch (error) { observationError = error instanceof Error ? error.message : String(error); }
    }
    const observed = this.peekBody();
    const body = this.bodyState(snapshot, observed);
    if (adapter) {
      const cells = observed?.cells;
      // Inventory is only the frame's own frozen sample, and it is announced as unavailable
      // (an omitted field) when the frame is not current or has no complete sample.
      const sample = observed ? observationInventory(observed) : undefined;
      const inventory = sample?.status === 'complete' ? sample.count : undefined;
      if (view === 'inventory') base.inventoryView = this.inventoryView(observed, inventory, equipmentOwner);
      return {
        ...base,
        body,
        state: this.stopping ? 'closing' : this.paused ? 'paused' : this.runtime.session.state,
        // 3D cells have their own x/y/z contract; they are not relabelled into the
        // legacy planar map. The web shows an explicit empty/unknown map instead.
        context: { ...this.runtime.bridge.context },
        position: undefined,
        // The unversioned adapter getter is never read here: it can move between reads
        // of one frame, so it is not evidence for this frame's inventory.
        inventory,
        ui: undefined,
        observation: {
          source: adapter.source,
          freshness: observed?.freshness ?? 'unknown',
          gap: observed?.gap ?? true,
          revision: observed?.revision ?? 'unknown',
          unknownCells: cells ? [...cells.values()].filter(cell => cell.cell === 'unknown' || cell.cell === 'unsupported').length : undefined,
          threeDimensional: true,
          mode: '3d',
        },
      };
    }
    if (!snapshot) {
      // A failed observation is unknown, not an empty world. Never turn a read error into cells={}.
      const offline = this.runtime.runtimeProfile === 'client-offline';
      const unknown = { source: 'unknown', freshness: 'unknown', available: false } as const;
      return { ...base, body, state: this.stopping ? 'closing' : this.paused ? 'paused' : offline ? 'read-only' : this.runtime.session.state, observation: {
        source: 'unknown', freshness: 'unknown', gap: true,
        ...(offline ? { fields: { pose: unknown, inventory: unknown, cells: unknown, ui: unknown } } : {}),
        ...(observationError ? { error: redact(observationError) } : {}),
      }, position: undefined, inventory: undefined, ui: undefined };
    }
    // Expose the observed cells so the top-down view reads real state instead of an absent field.
    return {
      ...base,
      body,
      state: this.stopping ? 'closing' : this.paused ? 'paused' : this.runtime.session.state,
      context: { ...this.runtime.bridge.context, cells: snapshot.cells },
      position: snapshot.position,
      inventory: planarInventory(snapshot, this.runtime.bridge.context),
      ui: snapshot.ui,
      observation: {
        source: snapshot.source,
        freshness: snapshot.freshness,
        gap: snapshot.gap,
        revision: snapshot.revision,
        unknownCells: Object.values(snapshot.cells).filter(cell => cell === 'unknown').length,
        fields: snapshot.fields,
        threeDimensional: false,
        mode: 'legacy-2d',
      },
    };
  }
  capabilities() {
    const bridge = this.runtime.bridge as { capabilities?: unknown };
    let snapshot: ReturnType<ClientBridgeCapabilities['snapshot']> | undefined;
    if (!this.runtime.bodyAdapter && this.runtime.observationAvailable()) {
      try { snapshot = this.runtime.bridge.snapshot(); } catch { /* Legacy state is unavailable. */ }
    }
    const body = this.bodyState(snapshot, this.peekBody());
    return {
      profile: this.runtime.bridge.context.serverProfileId,
      serverProfileId: this.runtime.bridge.context.serverProfileId,
      runtimeProfile: this.runtime.runtimeProfile,
      provider: this.providerMetadata,
      bridge: redact(bridge.capabilities ?? {}),
      skills: this.runtime.router.availableSkills?.() ?? [],
      inputsEnabled: this.runtime.inputsEnabled,
      body: body ? { threeDimensional: body.threeDimensional, mode: body.mode, source: body.source, dimension: body.dimension } : { threeDimensional: false, mode: 'unknown', source: 'unknown', dimension: this.runtime.bridge.context.dimension },
      limitations: [
        ...(this.providerMetadata.transport === 'unavailable' ? ['provider-unavailable'] : []),
        ...(this.runtime.bodyAdapter ? [] : [this.runtime.runtimeProfile === 'client-offline' ? 'verified-client-body-unavailable' : 'legacy-2d-body']),
        ...(this.runtime.bridge.lookAt ? [] : ['look-at-unavailable']),
        ...(this.runtime.bridge.dig ? [] : ['dig-unavailable']),
        ...(this.runtime.bridge.findPlace || this.runtime.bodyAdapter ? [] : ['place-navigation-unavailable']),
      ],
    };
  }
  goals(options: { limit?: number; cursor?: string } = {}) {
    const read = this.stableScopeRead();
    return read ? this.runtime.store.listGoalsPageForScope(read, options).items : [];
  }
  executions(options: { limit?: number; cursor?: string } = {}) {
    const read = this.stableScopeRead();
    return read ? this.runtime.store.listExecutionsPageForScope(read, options).items : [];
  }
  effects(executionId?: string, options: { limit?: number; cursor?: string } = {}) {
    const read = this.stableScopeRead();
    return read ? this.runtime.store.listEffectsPageForScope(read, { executionId, ...options }).items : [];
  }
  effectsPage(options: { executionId?: string; limit: number; cursor?: string }) {
    const read = this.stableScopeRead();
    if (!read) return { items: [], truncated: false, total: 0, limit: options.limit, cursor: options.cursor, nextCursor: undefined };
    const page = this.runtime.store.listEffectsPage(options.executionId, {
      ...options, scopeKey: read.scopeKey, maxLimit: 100,
    });
    return { ...page, limit: options.limit, cursor: options.cursor,
      total: this.runtime.store.countEffects(read.scopeKey, options.executionId) };
  }
  /**
   * Scoped memory page (G7), not an unscoped table dump. Pagination metadata is preserved so a
   * caller can page past the first window instead of mistaking a slice for the whole table.
   */
  placesPage(options: { limit?: number; cursor?: string; status?: string } = {}) { return this.runtime.memory.queryPlaces({ ...options, scope: this.runtime.memoryScope }); }
  places(options: { limit?: number; cursor?: string; status?: string } = {}) { return this.placesPage(options).items; }
  /**
   * Scoped episodic memory page (FEC-46). Episodes are filtered by the runtime's own attached
   * account/world/dimension scope, so a foreign scope's episodes are never returned. The old
   * unscoped `store.listEpisodes()` read leaked every world's episodes.
   */
  episodicPage(options: { limit?: number; cursor?: string } = {}) { return this.runtime.memory.queryEpisodic({ ...options, scope: this.runtime.memoryScope }); }
  episodes(options: { limit?: number; cursor?: string } = {}) { return this.episodicPage(options).items; }
  /** Scoped places + episodes in one control read; both are filtered by the attached scope. */
  memories(options: { limit?: number; cursor?: string } = {}) {
    const places = this.placesPage(options);
    const episodes = this.episodicPage(options);
    return { places: places.items, episodes: episodes.items };
  }
  events(cursor = '0', limit = 100, filter?: string) {
    return this.runtime.session.events.read(cursor, limit, filter, event => matchesBridgeScope(event.context, this.runtime.bridge));
  }
  /** Current event sequence head; SSE snapshots are labelled with it so snapshot and cursor agree. */
  eventsHead() { return this.runtime.session.events.head(); }
  private eventStreamScope?: string;
  private eventStreamGeneration?: string;
  /** Bind stream resume IDs to the live body identity and its attachment epochs. */
  eventsStreamEpoch() {
    const c = this.runtime.bridge.context;
    const scope = JSON.stringify([c.serverProfileId, c.accountId, c.worldGenerationId, c.dimension, c.connectionEpoch, c.bodyEpoch]);
    if (this.eventStreamScope !== undefined && this.eventStreamScope !== scope) this.eventStreamGeneration = `scope_${randomUUID()}`;
    this.eventStreamScope = scope;
    return this.eventStreamGeneration ?? this.runtime.session.events.bootEpoch;
  }
  private get providerMetadata(): ProviderMetadata {
    return typeof this.providerMetadataSource === 'function' ? this.providerMetadataSource() : this.providerMetadataSource;
  }
  provider() { return redact(this.providerMetadata); }
  /** Read-only capability report over the same attached Runtime (no start/dispatch). */
  diagnostics(options?: DoctorOptions): DoctorReport { return collectDoctorReport(this.runtime, options); }
  doctor(options?: DoctorOptions): DoctorReport { return this.diagnostics(options); }

  /** Resolve the current identity for scoped action reads; never substitute an account. */
  private stableScopeRead(): import('../persistence/store.js').StableScopeRead | undefined {
    const resolved = resolveStableScope(this.runtime.bridge.context);
    const scopeKey = this.runtime.runtimeScopeKey();
    return resolved.status === 'resolved' ? { scopeKey, scope: resolved.scope } : undefined;
  }
  /** Fence destructive control cleanup to the attached body identity, not just account scope. */
  private controlFence(): string {
    const c = this.runtime.bridge.context;
    return JSON.stringify([c.serverProfileId, c.accountId, c.worldGenerationId, c.dimension, c.connectionEpoch, c.bodyEpoch]);
  }

  /** Goal reads outside the attached stable scope are invisible; a goal id is not a global handle. */
  private scopedGoal(goalId: string) {
    const goal = this.runtime.store.getGoal(goalId);
    if (!goal) return undefined;
    const read = this.stableScopeRead();
    return read && this.runtime.store.getGoalScoped(goalId, read.scopeKey) ? goal : undefined;
  }

  // Only a committed change to the scheduler's active goal supersedes a turn.
  // A failed CAS, editing a queued goal, or saving while paused must not resume
  // the scheduler or interrupt an independent explicit chat command.
  private editGoal<T>(scope: import('../persistence/store.js').StableScopeRead, edit: () => T): T {
    const { store, scheduler } = this.runtime;
    const active = () => {
      const row = store.currentGoalForScope(scope);
      return row?.status === 'active' ? row : undefined;
    };
    const before = active();
    const result = edit();
    let changed = true;
    try {
      const after = active();
      changed = before?.goal_id !== after?.goal_id || before?.revision !== after?.revision;
    } finally {
      if (changed) {
        const old = this.messageGeneration;
        this.messageGeneration = new AbortController();
        old.abort();
        try { scheduler.humanControl('goal-changed'); } catch { /* interrupted before audit publication */ }
      }
    }
    return result;
  }

  /** Command receipts are scoped by the full stable body identity when it is available. */
  private commandScope(): string { return commandScopeFor(this.runtime.bridge.context); }

  /** Read a receipt from the current scope, falling back to the pre-v0.3 scope for replay. */
  private findReceipt(scope: string, requestId: string, context: Partial<BodyContext>) {
    const current = this.runtime.store.getActionReceipt(scope, requestId);
    if (current) return current;
    const legacy = legacyCommandScopeFor(context);
    return legacy === scope ? undefined : this.runtime.store.getActionReceipt(legacy, requestId);
  }

  /** Delete a claim only when it is still this caller's claim (another run may have replaced it). */
  private releaseClaim(claimKey: string, payloadHash: string) {
    if (this.inflight.get(claimKey) === payloadHash) this.inflight.delete(claimKey);
  }

  /** Called by the explicit paired loopback serve path after its fixed fixture starts. */
  allowWorkspaceNote(scopeKey: string, text: string): void {
    const scope = this.stableScopeRead();
    if (!scope || scope.scopeKey !== scopeKey || !this.runtime.observationAvailable()) return;
    this.workspaceNote = { text, scopeKey, fence: this.controlFence() };
  }

  // A visibility hint only. The POST independently checks live paired authorization.
  canShowWorkspaceHint(): boolean {
    const note = this.workspaceNote;
    return !!note && !this.closed && !this.stopping && !this.pausing && !this.paused
      && this.stableScopeRead()?.scopeKey === note.scopeKey && this.controlFence() === note.fence
      && this.runtime.observationAvailable();
  }

  private async workspaceCommand(request: CommandRequest, authorized: (() => boolean) | undefined): Promise<CommandResult> {
    const payloadHash = canonicalPayloadHash({ command: request.command, payload: {} });
    const envelope = (state: CommandResult['state'], code?: string, result?: unknown): CommandResult => ({
      requestId: WorkspaceConsultIdSchema.safeParse(request.requestId).success ? request.requestId : 'invalid',
      command: request.command, state, payloadHash, ...(code ? { code } : {}), ...(result ? { result } : {}),
    });
    const cancel = request.command === 'workspace.consult.cancel';
    const payload = (cancel ? WorkspaceConsultCancelPayloadSchema : WorkspaceConsultPayloadSchema).safeParse(request.payload);
    if (!WorkspaceConsultIdSchema.safeParse(request.requestId).success || request.expectedRevision !== undefined || !payload.success) {
      return envelope('rejected', 'workspace-consult-invalid');
    }
    const note = this.workspaceNote;
    const generation = this.abortSignal;
    const current = () => {
      if (!note || this.workspaceNote !== note || generation.aborted || this.closed || this.pausing || this.paused || this.stopping || !authorized?.()) return false;
      if (this.stableScopeRead()?.scopeKey !== note.scopeKey || this.controlFence() !== note.fence || !this.runtime.observationAvailable()) {
        this.workspaceNote = undefined; // No later replacement body can inherit this authorization.
        return false;
      }
      return true;
    };
    try {
      // Cancellation is an operator lifecycle action: it remains admissible while paused,
      // but still requires the paired request and an active consultation in this process.
      if (cancel) {
        if (this.workspaceIds.has(request.requestId) || this.workspaceCancelIds.has(request.requestId) || this.runtime.store.hasActionReceiptId(request.requestId)) {
          return envelope('conflict', 'workspace-consult-duplicate');
        }
        const target = WorkspaceConsultCancelPayloadSchema.parse(request.payload).consultId;
        const active = this.workspaceRuns.get(target);
        if (!active || active.signal.aborted || !note || this.workspaceNote !== note || !authorized?.()) return envelope('rejected', 'workspace-consult-not-active');
        this.workspaceCancelIds.add(request.requestId); // At most one successful cancel per admitted consultation.
        active.abort();
        return envelope('terminal', undefined, { canceled: true });
      }
      if (!current() || !note) return envelope('rejected', 'workspace-consult-unavailable');
      if (this.workspaceIds.has(request.requestId) || this.workspaceCancelIds.has(request.requestId) || this.runtime.store.hasActionReceiptId(request.requestId)) {
        return envelope('conflict', 'workspace-consult-duplicate');
      }
      if (this.workspaceIds.size >= 128) return envelope('rejected', 'workspace-consult-capacity');
      if (this.workspaceRuns.size) return envelope('rejected', 'workspace-consult-busy');
      const controller = new AbortController();
      const signal = AbortSignal.any([generation, controller.signal]);
      const live = () => !signal.aborted && current();
      this.workspaceIds.add(request.requestId);
      this.workspaceRuns.set(request.requestId, controller);
      try {
        const activity = await this.runtime.router.consultWorkspaceNote(note.text, live, signal);
        if (!live()) return envelope('rejected', 'workspace-consult-unavailable');
        if (activity !== 'explore' && activity !== 'gather' && activity !== 'unspecified') return envelope('rejected', 'workspace-consult-failed');
        return envelope('terminal', undefined, { activity });
      } finally { this.workspaceRuns.delete(request.requestId); }
    } catch {
      return envelope('rejected', generation.aborted || this.workspaceNote !== note ? 'workspace-consult-unavailable' : 'workspace-consult-failed');
    }
  }

  private manualGather = false;
  async command(input: unknown, workspaceAuthorized?: () => boolean): Promise<CommandResult> {
    const parsed = CommandRequestSchema.safeParse(input);
    if (!parsed.success) return { requestId: typeof (input as any)?.requestId === 'string' ? (input as any).requestId : 'invalid', command: 'message', state: 'rejected', code: 'invalid-command', payloadHash: canonicalPayloadHash(input) };
    const request = parsed.data;
    if (this.commissionOnly && !['pause', 'resume', 'stop', 'quit'].includes(request.command))
      return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'player-commission-command-disabled', payloadHash: '' };
    if (request.command === 'workspace.consult' || request.command === 'workspace.consult.cancel') return this.workspaceCommand(request, workspaceAuthorized);
    if (request.requestId.startsWith(WorkspaceConsultIdPrefix)) return { requestId: 'invalid', command: request.command, state: 'rejected', code: 'reserved-request-id', payloadHash: '' };
    const payloadHash = canonicalPayloadHash({ command: request.command, payload: request.payload, expectedRevision: request.expectedRevision });
    // Once closed the store is gone; refuse every command rather than touching a closed DB.
    if (this.closed) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'runtime-closed', payloadHash };
    const context = { ...this.runtime.bridge.context };
    if (this.runtime.runtimeProfile === minecraftProfile && ['message','goal.set','goal.revise'].includes(request.command)) {
      const provider = this.providerMetadata;
      if (provider.transport !== 'network' || !provider.networkEnabled || !provider.configured || !provider.model?.trim())
        return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'model-provider-not-configured', payloadHash };
    }
    if (request.command === 'operator.observe' || request.command === 'operator.gather') {
      const p = (request.command === 'operator.observe' ? OperatorObserve : OperatorGather).safeParse(request.payload);
      if (!workspaceAuthorized?.() || this.runtime.runtimeProfile !== minecraftProfile || !p.success
        || p.data.connectionEpoch !== context.connectionEpoch || p.data.bodyEpoch !== context.bodyEpoch) {
        return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'operator-scope-unavailable', payloadHash };
      }
    }
    const scope = this.commandScope();
    const requestJsonHash = canonicalPayloadHash(request);
    const contextStatus = resolveStableScope(context).status === 'resolved' ? 'resolved' : 'unresolved';
    // Atomic claim: a concurrent identical request must not execute twice. Comparing the
    // stored payload hash closes the read-then-insert race and distinguishes a true replay
    // from a different payload reusing the same requestId (FEC-29).
    const claimKey = `${scope}:${request.requestId}`;
    const claimed = this.inflight.get(claimKey);
    if (claimed !== undefined) {
      if (claimed === payloadHash) return { requestId: request.requestId, command: request.command, state: 'accepted', code: 'in-flight', payloadHash };
      return { requestId: request.requestId, command: request.command, state: 'conflict', code: 'command-payload-conflict', payloadHash };
    }
    this.inflight.set(claimKey, payloadHash);
    // Everything between the claim and the durable receipt is synchronous, so a concurrent caller
    // either sees the pending receipt or the in-flight claim, never a second execution.
    const old = this.findReceipt(scope, request.requestId, context);
    if (old) {
      this.releaseClaim(claimKey, payloadHash);
      // A legacy receipt predating payload_hash is still replayed rather than treated as a conflict.
      if (old.payloadHash && old.payloadHash !== payloadHash) return { requestId: request.requestId, command: request.command, state: 'conflict', code: 'command-payload-conflict', payloadHash };
      const replayState = old.status === 'pending' ? 'accepted' : old.status === 'completed' ? 'terminal' : old.status === 'conflict' ? 'conflict' : old.status === 'rejected' ? 'rejected' : 'unknown';
      // While stopping, a durable non-terminal command must not replay as accepted: nothing will
      // progress it and accepted would imply work is still happening.
      if (this.stopping && !lifecycleCommands.has(request.command) && replayState !== 'terminal') return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'stopping', payloadHash };
      // FEC-30: return the exact stored envelope and original failure code. Reconstructing
      // from result_json alone loses the state/code a client needs to replay deterministically.
      if (old.fullResult && typeof old.fullResult === 'object') return old.fullResult as CommandResult;
      return { requestId: request.requestId, command: request.command, state: replayState, ...(old.code ? { code: old.code } : {}), ...(old.result !== undefined ? { result: old.result } : {}), payloadHash };
    }
    // A completed receipt above is a replay, not a new write. Once shutdown
    // starts, admit neither a new goal mutation nor a pending receipt for it.
    if (this.stopping && (request.command === 'goal.set' || request.command === 'goal.revise')) {
      this.releaseClaim(claimKey, payloadHash);
      return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'stopping', payloadHash };
    }
    try { this.runtime.store.addActionReceipt({ receiptId: randomUUID(), scope, commandId: request.requestId, status: 'pending', payloadHash, context, requestJsonHash }); }
    catch {
      // The command has not started. Reporting "accepted/in-flight" here would claim
      // work that no durable receipt or execution exists for.
      this.releaseClaim(claimKey, payloadHash);
      return { requestId: request.requestId, command: request.command, state: 'unknown', code: 'receipt-unavailable', payloadHash };
    }
    const execution = this.execute(request, { scope, context, requestJsonHash, contextStatus, payloadHash });
    const settledRun = execution.then(() => undefined, () => undefined);
    this.activeRuns.set(claimKey, settledRun);
    const commit = (result: CommandResult) => {
      const state = result.state;
      // Conflict/rejected are decisions, not terminal success: persisting them as completed would replay a false terminal.
      const receiptStatus = state === 'accepted' ? 'pending' : state === 'unknown' ? 'unknown' : state === 'terminal' ? 'completed' : state === 'conflict' ? 'conflict' : 'rejected';
      const bare = { ...result, requestId: request.requestId, command: request.command, payloadHash };
      // A quit commits its own receipt before closing the runtime (see the quit case), so the
      // store is only closed here when that commit already happened.
      if (this.committedClaimKey === claimKey) return bare;
      try {
        this.runtime.store.updateActionReceipt(scope, request.requestId, receiptStatus, result.result, context, {
          code: result.code,
          fullResult: bare,
          requestJsonHash,
          contextStatus,
        });
      } catch {
        // The command may already have taken effect, but the durable receipt did not
        // commit. Report uncertainty instead of a terminal success the store cannot replay.
        return { ...bare, state: 'unknown' as const, code: result.code ?? 'receipt-write-failed' };
      }
      try { this.runtime.session.events.publish(`control.${request.command}`, { requestId: request.requestId, state, result: result.result }, true); }
      catch {
        // The receipt already committed. A diagnostic failure cannot change the result.
        this.runtime.session.events.publish('runtime.audit-write-failed', { requestId: request.requestId, command: request.command }, false);
        if (state === 'terminal' && (request.command === 'goal.set' || request.command === 'goal.revise')) this.runtime.scheduler.wake(request.command);
      }
      return bare;
    };
    try {
      const result = await execution;
      return commit(result);
    } catch (error) {
      if (error instanceof ProviderTurnIncomplete) {
        return commit({
          requestId: request.requestId, command: request.command, state: 'unknown', code: 'model-turn-incomplete',
          result: { toolTurnsCompleted: error.toolTurnsCompleted, ...(error instanceof CheckpointTurnIncomplete && error.resumeEligible ? { resumeEligible: true } : {}) }, payloadHash,
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      // An abort is the operator's pause/stop taking effect, not a client error.
      const code = (this.stopping || this.pausing) && message === 'The operation was aborted' ? 'stopping' : message;
      return commit({ requestId: request.requestId, command: request.command, state: code.startsWith('goal-revision-conflict') ? 'conflict' : 'rejected', code, payloadHash });
    } finally {
      // Delete only this run's entry: a newer run for the same requestId may already be registered.
      if (this.activeRuns.get(claimKey) === settledRun) this.activeRuns.delete(claimKey);
      this.releaseClaim(claimKey, payloadHash);
    }
  }

  private async execute(request: CommandRequest, receipt: { scope: string; context: BodyContext; requestJsonHash: string; contextStatus: string; payloadHash: string }): Promise<CommandResult> {
    const claimKey = `${receipt.scope}:${request.requestId}`;
    const payload = request.payload;
    switch (request.command) {
      case 'operator.observe':
      case 'operator.gather': {
        const { command, requestId } = request;
        const reject = (code: string): CommandResult => ({ requestId, command, state: 'rejected', code, payloadHash: '' });
        if (this.paused || this.pausing || this.stopping || this.runtime.session.state !== 'running'
          || !this.runtime.observationAvailable() || !minecraftReady(this.runtime.bridge)) return reject('candidate-not-ready');
        const ctx = { signal: this.abortSignal, owner: this.runtime.ownerId };
        if (command === 'operator.observe') {
          const name = OperatorObserve.parse(payload).view === 'inventory' ? 'get_inventory' : 'query_local_world';
          const result = await this.runtime.router.invoke({ id: requestId, name, arguments: '{}' }, ctx);
          return { requestId, command, state: result.ok ? 'terminal' : 'rejected', result, payloadHash: '' };
        }
        const { block, count, minimum } = OperatorGather.parse(payload);
        if (this.manualGather) return reject('operator-busy');
        if (!this.runtime.inputsEnabled || !minecraftBudget(this.runtime.bridge, block)) return reject('candidate-input-disabled');
        this.manualGather = true;
        try {
          const args = { skill: 'gather_blocks', block, count, minimum };
          const result = await this.runtime.router.invoke({ id: requestId, name: 'start_skill', arguments: JSON.stringify(args) }, ctx);
          return { requestId, command, state: result.ok ? 'terminal' : 'unknown', result, payloadHash: '' };
        } finally { this.manualGather = false; }
      }
      case 'workspace.consult':
      case 'workspace.consult.cancel':
        throw new Error('workspace-consult-unavailable'); // Never enters the durable command runner.
      case 'arm': {
        z.object({}).strict().parse(payload);
        const service = this.runtime.bridgeService;
        if (!service || this.paused || this.stopping) return { requestId: request.requestId, command: request.command, state: 'rejected', code: !service ? 'bridge-control-unavailable' : this.stopping ? 'stopping' : 'paused', payloadHash: '' };
        const result = service.armControl();
        if (result.allowed) this.runtime.scheduler.wake('control-armed');
        return { requestId: request.requestId, command: request.command, state: result.allowed ? 'terminal' : 'rejected',
          ...(result.allowed ? {} : { code: 'bridge-control-not-ready' }), result, payloadHash: '' };
      }
      case 'disarm': {
        z.object({}).strict().parse(payload);
        const service = this.runtime.bridgeService;
        if (!service) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'bridge-control-unavailable', payloadHash: '' };
        await service.revokeControl('operator-disarm');
        const status = service.status();
        return { requestId: request.requestId, command: request.command, state: status.shutdown.releaseUncertain ? 'unknown' : 'terminal', result: status.control, payloadHash: '' };
      }
      case 'goal.set': {
        const p = GoalSetPayloadSchema.parse(payload);
        if (p.createOnly && request.expectedRevision !== 0) throw new Error('goal-create-requires-zero');
        // A goal id is only writable inside the scope that already owns it. Reusing an id from
        // another world must not overwrite its body_context (or its CAS chain) from here (G7).
        const read = this.stableScopeRead();
        if (!read) throw new Error('goal-scope-unresolved');
        const existing = this.runtime.store.getGoal(p.goalId);
        if (existing && !this.runtime.store.getGoalScoped(p.goalId, read.scopeKey)) throw new Error(`goal-scope-mismatch:${p.goalId}`);
        const revision = existing ? existing.revision + 1 : 1; if (request.expectedRevision !== undefined && (existing?.revision ?? 0) !== request.expectedRevision) throw new Error(`goal-revision-conflict:${existing?.revision ?? 0}`);
        // A historical oversized row must still be stoppable, never reactivated
        // or rewritten through this exception. The CAS above must be explicit.
        const retire = existing && !p.createOnly && request.expectedRevision === existing.revision
          && p.text === existing.spec?.text && ((existing.status === 'active' && p.status === 'paused') ||
            ((existing.status === 'active' || existing.status === 'paused') && (p.status === 'completed' || p.status === 'canceled')));
        if (!retire) checkGoalSize(p.goalId, p.text);
        this.editGoal(read, () => this.runtime.store.saveGoal({ goalId: p.goalId, revision, status: p.status ?? existing?.status ?? 'active', text: p.text, context: read.scope }, p.createOnly));
        return { requestId: request.requestId, command: request.command, state: 'terminal', result: this.scopedGoal(p.goalId), payloadHash: '' };
      }
      case 'goal.revise': {
        const p = GoalRevisePayloadSchema.parse(payload);
        checkGoalSize(p.goalId, p.change);
        // A foreign-scope goal id is not addressable through this body's control surface (G7).
        const read = this.stableScopeRead();
        if (!read || !this.runtime.store.getGoalScoped(p.goalId, read.scopeKey)) return { requestId: request.requestId, command: request.command, state: 'rejected', code: `goal-scope-mismatch:${p.goalId}`, payloadHash: '' };
        const result = this.editGoal(read, () => this.runtime.store.reviseGoal(p.goalId, p.expectedRevision ?? request.expectedRevision ?? 0, p.change));
        return { requestId: request.requestId, command: request.command, state: 'terminal', result, payloadHash: '' };
      }
      case 'message': {
        const p = MessagePayloadSchema.parse(payload);
        if (/^[\s\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]*[\/／∕⁄]/u.test(p.text)) throw new Error('unknown-slash-command');
        if (this.paused) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'paused', result: { queued: false }, payloadHash: '' };
        const goal = p.goalId ? this.scopedGoal(p.goalId) : undefined;
        if (p.goalId && !goal) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'goal-scope-mismatch', payloadHash: '' };
        const store = this.runtime.store;
        const scope = this.stableScopeRead();
        const goalRevision = p.goalRevision ?? goal?.revision;
        const checkpointKey = scope && p.goalId && goalRevision !== undefined
          ? { scopeKey: scope.scopeKey, goalId: p.goalId, goalRevision } : undefined;
        const owner = this.runtime.ownerId;
        const fence = this.controlFence();
        const signal = AbortSignal.any([this.abortSignal, this.messageGeneration.signal]);
        const generation = this.runtime.scheduler.generation;
        const live = () => !signal.aborted && !this.closed && !this.paused && !this.pausing && !this.stopping
          && this.runtime.ownerId === owner && this.runtime.scheduler.generation === generation && this.controlFence() === fence;
        const current = () => {
          if (!live() || !scope || !checkpointKey || this.checkpointInvalidationFailed || !this.runtime.observationAvailable()) return false;
          const row = store.currentGoalForScope(scope);
          return row?.status === 'active' && row.goal_id === checkpointKey.goalId && row.revision === goalRevision;
        };
        if (p.checkpoint || p.resume) {
          if (!checkpointKey || !this.runtime.modelCheckpointDurable || !current()) throw new Error('model-continuation-unavailable');
          this.runtime.enableModelCheckpointInterlock();
        } else if (checkpointKey && store.hasTurnCheckpoint(checkpointKey)) throw new Error('model-turn-checkpoint-held');
        else if (p.goalId !== undefined ? !current() : p.goalRevision !== undefined) throw new Error('goal-revision-conflict');
        const source = p.checkpoint && checkpointKey ? { ...checkpointKey, owner, requestId: request.requestId, payloadHash: receipt.payloadHash } : undefined;
        const resume = p.resume;
        const continuation = resume && checkpointKey ? { current, claim: () => {
          let messages: ReturnType<typeof restoreCheckpoint>;
          const claimed = store.claimTurnCheckpoint({ ...checkpointKey, owner, ...resume }, receipt.scope, this.runtime.modelResumeFromClean,
            history => Boolean(messages = restoreCheckpoint(history)));
          return claimed ? messages : undefined;
        } } : undefined;
        const run = await this.runtime.loop.run([{ role: 'user', content: p.text }], undefined, signal, {
          planCurrent: p.goalId ? current : live,
          goalId: p.goalId, goalRevision, store, owner, checkpointKey, checkpoint: source, checkpointCurrent: source ? current : undefined, continuation,
        });
        if (this.stopping) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'stopping', result: { queued: false }, payloadHash: '' };
        if (run.response.stopReason === 'goal-revision-conflict') return { requestId: request.requestId, command: request.command, state: 'conflict', code: 'goal-revision-conflict', result: run, payloadHash: '' };
        return { requestId: request.requestId, command: request.command, state: 'terminal', result: run, payloadHash: '' };
      }
      case 'chat': { const p = ChatPayloadSchema.parse(payload); if (this.paused) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'paused', payloadHash: '' }; const result = await this.runtime.router.invoke({ id: request.requestId, name: 'send_chat', arguments: JSON.stringify({ text: p.text }) }, { signal: this.abortSignal, owner: this.runtime.ownerId }); if (this.stopping) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'stopping', result, payloadHash: '' }; return { requestId: request.requestId, command: request.command, state: result.ok ? 'terminal' : 'unknown', result, payloadHash: '' }; }
      case 'pause': {
        // Abort first so the pausing event precedes any command receipt that reflects the abort.
        // Stop/quit is terminal: a later pause must not clear `stopping`, or a replay of resume
        // could reopen a runtime whose scheduler and body were already shut down.
        this.pausesInFlight++;
        try {
          this.abortActive(); this.paused = true;
          const retired = this.invalidateModelCheckpoints();
          // Pause reaches the real scheduler and skill lifecycle, not just a control flag.
          try { this.runtime.scheduler.pause(); } catch { /* scheduler already stopped */ }
          try { this.runtime.lifecycle.humanControl('pause'); } catch { /* lifecycle already terminal */ }
          if (this.runtime.runtimeProfile === 'client-offline') await this.runtime.bridgeService?.revokeControl('operator-pause');
          // Abort the runs that already started and cancel their executions so paused means every
          // in-flight write has stopped, not merely that new ones are refused.
          await this.cancelActiveExecutions();
          const settled = await this.settled([
            ...this.activeExcept(claimKey), this.runtime.whenActionsSettle(),
          ]);
          const releaseUncertain = this.runtime.bridgeService?.status().shutdown.releaseUncertain === true;
          const complete = settled && !releaseUncertain && retired;
          this.runtime.session.events.publish('runtime.pausing', { settled, releaseUncertain }, true);
          return { requestId: request.requestId, command: request.command, state: complete ? 'terminal' : 'unknown',
            ...(complete ? {} : { code: !retired ? 'model-checkpoint-invalidation-failed' : releaseUncertain ? 'input-release-unverified' : 'execution-settlement-timeout' }),
            result: { paused: true, settled, releaseUncertain }, payloadHash: '' };
        } finally { this.pausesInFlight--; }
      }
      case 'resume': {
        // A stop/quit that already landed wins: resume must not clear the paused/stopping state.
        if (this.closed || this.stopping || this.quitting) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'stopping', result: { paused: true, stopping: true }, payloadHash: '' };
        if (this.pausing) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'pause-in-progress', payloadHash: '' };
        const admitted = this.abortSignal;
        // Resume is a fresh admission decision. If the previous session failed, re-verify it
        // through the session recovery path rather than claiming the runtime is healthy.
        if (this.runtime.session.state === 'recoverable-failure' || this.runtime.session.state === 'suspended'
          || this.runtime.sessionSupervisor.state === 'disconnected') {
          try { await this.runtime.recover(); }
          catch (error) {
            // Disconnect is not a pause. Rejection neither applies nor lifts an operator pause.
            return { requestId: request.requestId, command: request.command, state: 'rejected', code: error instanceof Error ? error.message : String(error),
              result: { paused: this.paused, session: this.runtime.session.state }, payloadHash: '' };
          }
        }
        if (this.stopping) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'stopping', payloadHash: '' };
        // Recovery can outlive even the operator pause's settlement deadline.
        // A fresh connection is not permission to undo a later interruption.
        if (admitted.aborted) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'pause-superseded-resume', payloadHash: '' };
        this.runtime.scheduler.resume();
        this.paused = false;
        this.runtime.scheduler.wake('runtime-resumed');
        return { requestId: request.requestId, command: request.command, state: 'terminal', result: { paused: false, session: this.runtime.session.state, schedulerPaused: this.runtime.scheduler.pausedValue }, payloadHash: '' };
      }
      case 'recover': {
        if (this.closed || this.stopping || this.quitting) return { requestId: request.requestId, command: request.command, state: 'rejected', code: 'stopping', payloadHash: '' };
        // Recovery is deliberately explicit: it re-observes the body and reconciles pending
        // effects through the session's bounded budget. It never fabricates a successful state.
        try {
          if (this.runtime.runtimeProfile === 'client-offline' && !this.runtime.observationAvailable()) throw new Error('verified-client-body-unavailable');
          const result = await this.runtime.recover();
          return { requestId: request.requestId, command: request.command, state: 'terminal', result, payloadHash: '' };
        } catch (error) {
          return { requestId: request.requestId, command: request.command, state: 'rejected', code: error instanceof Error ? error.message : String(error), result: { session: this.runtime.session.state, attempts: this.runtime.session.recoveryAttempts, budget: this.runtime.session.recoveryBudget }, payloadHash: '' };
        }
      }
      case 'stop': {
        if (this.stopping) { const report = await this.cancelActiveExecutions(); const body = await this.releaseBody(); return { requestId: request.requestId, command: request.command, state: 'accepted', result: { stopping: true, ...report, body }, payloadHash: '' }; }
        const fence = this.controlFence();
        this.abortActive(); this.stopping = true; this.paused = true; this.runtime.scheduler.close(); this.runtime.lifecycle.humanControl('stop');
        const retired = this.invalidateModelCheckpoints();
        const body = await this.releaseBody();
        if (this.controlFence() !== fence) return { requestId: request.requestId, command: request.command, state: 'unknown', code: 'body-context-changed', result: { stopping: true, body }, payloadHash: '' };
        // Capture what was in flight: the aborted message receipt settles before the stop event is published.
        await this.settled(this.activeExcept(claimKey));
        if (this.controlFence() !== fence) return { requestId: request.requestId, command: request.command, state: 'unknown', code: 'body-context-changed', result: { stopping: true, body }, payloadHash: '' };
        const report = await this.cancelActiveExecutions();
        this.runtime.session.events.publish('runtime.stopping', { reason: 'stop', ...report, body }, true);
        return { requestId: request.requestId, command: request.command, state: retired ? 'accepted' : 'unknown',
          ...(!retired ? { code: 'model-checkpoint-invalidation-failed' } : {}), result: { stopping: true, ...report, body }, payloadHash: '' };
      }
      case 'cancel': {
        const p = CancelPayloadSchema.parse(payload);
        const execution = this.runtime.store.getActionableExecution(p.executionId, this.runtime.bridge.context);
        if (execution?.executionId !== p.executionId) return { requestId: request.requestId, command: request.command, state: 'unknown', code: 'execution-not-found', payloadHash: '' };
        const goal = this.scopedGoal(execution.goalId);
        const scope = this.stableScopeRead();
        const retired = !goal || !scope || this.invalidateModelCheckpoints({ scopeKey: scope.scopeKey, goalId: execution.goalId, goalRevision: goal.revision });
        const invoke = await this.runtime.router.invoke({ id: request.requestId, name: 'cancel_execution', arguments: JSON.stringify(p) });
        const after = this.runtime.store.getExecutionById(execution.executionId);
        return { requestId: request.requestId, command: request.command, state: !retired ? 'unknown' : terminal.has(after?.status ?? '') ? 'terminal' : invoke.ok ? 'accepted' : 'unknown',
          code: !retired ? 'model-checkpoint-invalidation-failed' : invoke.ok ? undefined : invoke.error, result: after, payloadHash: '' };
      }
      case 'save': { const checkpoint = { checkpointId: `runtime-${this.runtime.clock.now()}`, executionId: 'runtime', revision: (this.runtime.store.getLatestCheckpoint('runtime')?.revision ?? 0) + 1, payload: this.status() }; this.runtime.store.saveCheckpoint(checkpoint); return { requestId: request.requestId, command: request.command, state: 'terminal', result: checkpoint, payloadHash: '' }; }
      case 'quit': {
        if (this.quitting) return { requestId: request.requestId, command: request.command, state: 'accepted', code: 'shutdown-in-progress', payloadHash: '' };
        const fence = this.controlFence();
        this.abortActive(); this.quitting = true; this.stopping = true; this.paused = true; this.runtime.scheduler.close(); this.runtime.lifecycle.humanControl('quit');
        const body = await this.releaseBody();
        if (this.controlFence() !== fence) return { requestId: request.requestId, command: request.command, state: 'unknown', code: 'body-context-changed', result: { stopping: true, body }, payloadHash: '' };
        await this.settled(this.activeExcept(claimKey));
        if (this.controlFence() !== fence) return { requestId: request.requestId, command: request.command, state: 'unknown', code: 'body-context-changed', result: { stopping: true, body }, payloadHash: '' };
        const cancellations = await this.cancelActiveExecutions();
        try { this.runtime.session.events.publish('runtime.shutdown-requested', { ...cancellations, body }, true); } catch { /* cleanup must still run */ }
        this.committedClaimKey = claimKey;
        const payloadHash = canonicalPayloadHash({ command: request.command, payload: request.payload, expectedRevision: request.expectedRevision });
        const envelope = (report: { complete: boolean; uncertain: string[] }): CommandResult => ({
          requestId: request.requestId, command: request.command, state: report.complete ? 'accepted' : 'unknown',
          ...(report.complete ? {} : { code: 'shutdown-unverified' }),
          result: { stopping: true, ...cancellations, body, cleanup: report.complete ? 'complete' : 'uncertain', uncertain: report.uncertain, closed: report.complete }, payloadHash,
        });
        let receiptWritten = false;
        const report = await this.runtime.close(shutdown => {
          const durable = envelope(shutdown);
          this.runtime.store.updateActionReceipt(receipt.scope, request.requestId, shutdown.complete ? 'completed' : 'unknown', durable.result, receipt.context, {
            code: durable.code, fullResult: durable, requestJsonHash: receipt.requestJsonHash, contextStatus: receipt.contextStatus,
          });
          const notify = this.runtime.session.events.stage('control.quit', { requestId: request.requestId, state: durable.state, result: durable.result }, true);
          return () => { receiptWritten = true; notify(); };
        }, body.error && body.error !== 'release-capability-unavailable' ? ['body-release-unverified'] : []);
        const result = envelope(receiptWritten ? report : {
          complete: false, uncertain: [...new Set([...report.uncertain, 'shutdown-receipt-unverified'])],
        });
        return { ...result, result: { ...(result.result as object), closed: report.complete } };
      }
    }
  }

  /** Best-effort release of held body inputs; failures are reported, not thrown. */
  private async releaseBody(): Promise<{ released: boolean; error?: string }> {
    const bridge = this.runtime.bridge as { releaseOwnedInputs?: () => Promise<unknown> | unknown; stopBody?: () => Promise<unknown> | unknown };
    try {
      const release = bridge.releaseOwnedInputs ?? bridge.stopBody;
      if (!release) return { released: false, error: 'release-capability-unavailable' };
      const proof = await release.call(bridge) as { released?: boolean } | undefined;
      return proof?.released === true ? { released: true } : { released: false, error: 'input-release-unverified' };
    } catch (error) { return { released: false, error: error instanceof Error ? error.message : String(error) }; }
  }

  /**
   * Best-effort stop of every non-terminal execution in the attached stable scope. Only a
   * durable `canceled` status is reported as canceled: an invoke that succeeded but left the
   * row running is unconfirmed, not a cancellation, and a foreign row stays untouched.
   */
  private async cancelActiveExecutions() {
    try { this.runtime.cancelOwnedExecutions(); } catch { /* physical owner abort remains best effort */ }
    const read = this.stableScopeRead();
    return read ? this.runtime.store.cancelActiveForScope(read) : { canceled: [] };
  }
}

export type { CommandRequest };
export { CommandRequestSchema };
