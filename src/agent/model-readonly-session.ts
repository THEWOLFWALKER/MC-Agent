import { z } from 'zod';
import { minecraftBinding, minecraftInventory } from '../adapters/minecraft/candidate.js';
import { currentBodyObservation, observationInventory, type BodyPort, type WorldObservation } from '../motor/contracts.js';
import { projectInventoryView } from '../control/inventory-view.js';
import { observationBinding, observationSequence } from '../motor/observation-authority.js';
import type { CellKnowledge, Pose3D } from '../motor/types.js';
import { ProviderSession } from '../providers/session.js';
import { ProviderError, raceAbort } from '../providers/shared.js';
import type { ModelProvider } from '../providers/scripted/index.js';
import { sanitizeMaterials, type MaterialStack } from './mc-change-summary.js';
import type { ToolDefinition } from './router.js';

const emptyArgs = z.object({}).strict();
const worldArgs = z.object({ radius: z.number().int().min(1).max(4).optional() }).strict();
type Inventory = { status: 'unknown' } | { status: 'complete'; items: readonly MaterialStack[] };
type Cell = { x: number; y: number; z: number; cell: CellKnowledge; block?: string };
type World = { dimension: string; pose: Pose3D; cells: Cell[] };
export type ReadonlyObservation =
  | { ok: true; identity: string; view: World & { inventory: Inventory } }
  | { ok: false; identity: string; reason: 'observation-unavailable' | 'observation-stale' | 'observation-gap' };
export type ReadonlyFrameSource = { identity(): string; observe(): Promise<ReadonlyObservation> };
export type ReadonlyToolResult =
  | { ok: true; result: Inventory | World }
  | { ok: false; code: 'forbidden' | 'invalid-arguments' | 'observation-changed' | 'observation-unavailable'; error: string };

// Worst-case one token per UTF-8 byte instead of assuming an average characters/token ratio.
export const READONLY_LIMITS = Object.freeze({ maxTurns: 3, maxRequestBytes: 32 * 1024, maxOutputBytes: 2048,
  requestTimeoutMs: 30_000, sessionTimeoutMs: 60_000 });
export type ReadonlySessionLimits = Partial<Record<keyof typeof READONLY_LIMITS, number>>;

export function createReadonlyTools(): readonly ToolDefinition[] {
  return Object.freeze([
    { name: 'get_inventory', description: 'Read the current player inventory. Unknown does not mean empty.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'query_local_world', description: 'Read nearby observed cells (default radius 2). Omitted cells are unknown.', parameters: { type: 'object', properties: { radius: { type: 'integer', minimum: 1, maximum: 4 } }, additionalProperties: false } },
  ]);
}

export function validateReadonlyToolCall(name: string, rawArgs: unknown) {
  if (name !== 'get_inventory' && name !== 'query_local_world') throw new Error('readonly-tool-forbidden');
  if (typeof rawArgs !== 'string' || Buffer.byteLength(rawArgs) > READONLY_LIMITS.maxOutputBytes) throw new Error('readonly-tool-arguments-invalid');
  let value: unknown;
  try { value = JSON.parse(rawArgs); } catch { throw new Error('readonly-tool-arguments-invalid'); }
  const parsed = (name === 'get_inventory' ? emptyArgs : worldArgs).safeParse(value);
  if (!parsed.success) throw new Error('readonly-tool-arguments-invalid');
  return { name, arguments: parsed.data as { radius?: number } };
}

function distance(pose: Pose3D, cell: Cell) {
  return Math.max(Math.abs(cell.x - Math.floor(pose.x)), Math.abs(cell.y - Math.floor(pose.y)), Math.abs(cell.z - Math.floor(pose.z)));
}

/** Only the candidate (or an explicit offline simulator) may supply model observations. */
export function createBodyReadonlyFrameSource(body: BodyPort, onSample?: (frame: WorldObservation) => void): ReadonlyFrameSource {
  function current() {
    try {
      const frame = body.peek?.();
      if (!frame || !currentBodyObservation(frame, body, body.context) || observationSequence(frame.revision) === undefined) return;
      const binding = frame.source === 'simulated' ? observationBinding(frame, body, body.context) : minecraftBinding(frame, body, body.context);
      if (!binding) return;
      const { x, y, z, yaw, pitch } = frame.pose;
      if (![x, y, z, yaw, pitch].every(Number.isFinite)) return;
      return { frame, identity: JSON.stringify([binding.context, binding.id]), pose: { x, y, z, yaw, pitch } };
    } catch { return; }
  }
  return {
    identity: () => current()?.identity ?? '',
    async observe() {
      const snapshot = current();
      if (!snapshot) return { ok: false, identity: '', reason: 'observation-unavailable' };
      const { frame, identity, pose } = snapshot;
      const slots = minecraftInventory(frame);
      let inventory: Inventory = { status: 'unknown' };
      if (frame.source === 'observed-server') {
        const total = observationInventory(frame);
        const view = projectInventoryView(frame.revision, total.status === 'complete' ? total.count : undefined, slots);
        if (view.state === 'complete') inventory = { status: 'complete', items: view.items };
      } else if (slots) {
        inventory = { status: 'complete', items: sanitizeMaterials(slots, slots.length) };
      }
      onSample?.(frame);
      const cells: Cell[] = [];
      for (const { pos: { x, y, z }, cell, block } of frame.cells.values()) {
        if (![x, y, z].every(Number.isSafeInteger) || distance(pose, { x, y, z, cell }) > 4) continue;
        cells.push({ x, y, z, cell, ...(block && /^[a-z][a-z0-9_]{0,63}$/.test(block) ? { block } : {}) });
      }
      cells.sort((a, b) => distance(pose, a) - distance(pose, b));
      return { ok: true, identity, view: { dimension: frame.dimension, pose, inventory, cells: cells.slice(0, 64) } };
    },
  };
}

// Rebuild a data-only result even at the injected offline source boundary. Zod strips
// unlisted fields recursively; no source object is placed directly in canonical history.
const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const inventoryProjection = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unknown') }),
  z.object({ status: z.literal('complete'), items: z.array(z.object({ item: identifier, count: z.number().int().positive().safe() })).max(64) }),
]);
const coordinate = z.number().finite();
const blockCoordinate = z.number().int().safe();
const worldProjection = z.object({
  dimension: z.string().regex(/^[a-z0-9_:/.-]{1,128}$/),
  pose: z.object({ x: coordinate, y: coordinate, z: coordinate, yaw: coordinate, pitch: coordinate }),
  cells: z.array(z.object({ x: blockCoordinate, y: blockCoordinate, z: blockCoordinate,
    cell: z.enum(['free', 'blocked', 'unknown', 'unsupported']), block: identifier.optional() })).max(64),
});

export async function executeReadonlyTool(name: string, rawArgs: unknown, source: ReadonlyFrameSource,
  expectedIdentity?: string, _markMutation?: () => void): Promise<ReadonlyToolResult> {
  let call: ReturnType<typeof validateReadonlyToolCall>;
  try { call = validateReadonlyToolCall(name, rawArgs); }
  catch (error) {
    return error instanceof Error && error.message === 'readonly-tool-forbidden'
      ? { ok: false, code: 'forbidden', error: 'readonly-tool-forbidden' }
      : { ok: false, code: 'invalid-arguments', error: 'readonly-tool-arguments-invalid' };
  }
  const changed = { ok: false, code: 'observation-changed', error: 'readonly-observation-changed' } as const;
  try {
    const identity = source.identity();
    if (expectedIdentity !== undefined && identity !== expectedIdentity) return changed;
    if (!identity) return { ok: false, code: 'observation-unavailable', error: 'observation-unavailable' };
    const observation = await source.observe();
    if (source.identity() !== identity || observation.identity !== identity) return changed;
    if (observation.ok !== true) {
      const error = observation.reason === 'observation-stale' || observation.reason === 'observation-gap' ? observation.reason : 'observation-unavailable';
      return { ok: false, code: 'observation-unavailable', error };
    }
    if (call.name === 'get_inventory') return { ok: true, result: inventoryProjection.parse(observation.view.inventory) };
    const { dimension, pose, cells } = worldProjection.parse(observation.view);
    const radius = call.arguments.radius ?? 2;
    return { ok: true, result: { dimension, pose, cells: cells.filter(cell => distance(pose, cell) <= radius).slice(0, 64) } };
  } catch { return { ok: false, code: 'observation-unavailable', error: 'observation-unavailable' }; }
}

const responseSchema = z.object({
  stopReason: z.enum(['stop', 'end_turn', 'tool_calls']), text: z.string().optional(),
  toolCalls: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), arguments: z.string().min(1) }).strict()).optional(),
  usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).optional(),
}).strict();

export async function runReadonlySession(provider: ModelProvider, source: ReadonlyFrameSource, input: string,
  options: ReadonlySessionLimits = {}, onResult?: (result: ReadonlyToolResult) => void) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('readonly-input-invalid');
  const limits = { ...READONLY_LIMITS, ...options };
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    if (!Object.hasOwn(READONLY_LIMITS, key) || !Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > READONLY_LIMITS[key]) {
      throw new Error('readonly-limit-invalid');
    }
  }
  const deadline = performance.now() + limits.sessionTimeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.sessionTimeoutMs);
  let failure = 'readonly-provider-failed';
  const bounded: ModelProvider = {
    cancel: () => provider.cancel(),
    async complete(messages, tools) {
      const request = new AbortController();
      const signal = AbortSignal.any([controller.signal, request.signal]);
      const until = performance.now() + limits.requestTimeoutMs;
      const timeout = setTimeout(() => request.abort(), limits.requestTimeoutMs);
      try {
        // CanonicalHistory retains prior batches in memory. Only the most recent complete
        // assistant/result group is current enough to send alongside this user's question.
        const latest = messages.map(message => message.role).lastIndexOf('assistant');
        const current = messages.filter((message, index) => index >= latest || message.role === 'user' || message.role === 'system');
        if (performance.now() >= deadline) throw new Error('readonly-session-timeout');
        const raw = await raceAbort(provider.complete(current, structuredClone(tools), signal), signal);
        if (Buffer.byteLength(JSON.stringify(raw)) > limits.maxOutputBytes || (raw.usage?.outputTokens ?? 0) > 2048) {
          failure = 'readonly-output-limit';
          throw new Error(failure);
        }
        const response = responseSchema.parse(raw);
        if ((response.usage?.inputTokens ?? 0) > 32 * 1024 || (response.toolCalls?.length
          ? response.stopReason !== 'tool_calls' : response.stopReason === 'tool_calls' || !response.text?.trim())) throw new Error(failure);
        // Tool-call prose can echo a prior observation. Only the structured calls
        // participate in pairing; never append that prose to the next request.
        return response.toolCalls?.length ? { ...response, text: '' } : response;
      } finally {
        clearTimeout(timeout);
        if (request.signal.aborted || performance.now() >= until) {
          failure = 'readonly-request-timeout';
          throw new Error(failure);
        }
      }
    },
  };
  try {
    const identity = source.identity();
    if (!identity) { failure = 'readonly-observation-unavailable'; throw new Error(failure); }
    const session = new ProviderSession({
      providers: { readonly: bounded }, tools: [...createReadonlyTools()], reportsMutationBoundary: true,
      maxTurns: limits.maxTurns, maxRequestBytes: limits.maxRequestBytes,
      context: {
        identity: () => {
          if (source.identity() !== identity) throw new ProviderError('provider-context-changed');
          if (performance.now() >= deadline) throw new Error('readonly-session-timeout');
          return identity;
        },
        read: () => ({ mode: 'read-only', missingFacts: 'unknown' }),
      },
      execute: async call => {
        const result = await executeReadonlyTool(call.name, call.arguments, source, identity);
        if (!result.ok && result.code === 'observation-changed') { failure = 'readonly-observation-changed'; controller.abort(); }
        onResult?.(result);
        return result;
      },
    });
    const { response } = await raceAbort(session.run(input, { signal: controller.signal }), controller.signal);
    if (performance.now() >= deadline) throw new Error('readonly-session-timeout');
    return { response };
  } catch (error) {
    if (performance.now() >= deadline || controller.signal.aborted && failure !== 'readonly-observation-changed') throw new Error('readonly-session-timeout');
    if (error instanceof ProviderError) {
      if (error.message === 'provider-max-turns') failure = 'readonly-max-turns';
      if (error.message === 'provider-context-changed') failure = 'readonly-observation-changed';
      if (['canonical-history-budget-exceeded', 'provider-request-budget-exceeded'].includes(error.message)) failure = 'readonly-request-budget';
    }
    throw new Error(failure);
  } finally { clearTimeout(timer); }
}
