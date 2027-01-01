import { isDeepStrictEqual } from 'node:util';
import { approvedMinecraft, minecraftBinding, minecraftProfile, minecraftReady } from '../adapters/minecraft/candidate.js';
import type { RuntimeAssembly } from '../execution/factory.js';
import { currentBodyObservation, type WorldObservation } from '../motor/contracts.js';
import { createPlayerReadonlyProvider, type ReadonlyModelOptions } from '../providers/model-readonly.js';
import { validPlayerCall } from '../providers/player-readonly.js';
import { raceAbort } from '../providers/shared.js';
import type { ModelProvider, ToolCall } from '../providers/scripted/index.js';
import { createBodyReadonlyFrameSource, runReadonlySession, type ReadonlyToolResult } from './model-readonly-session.js';

type ReadKind = 'inventory' | 'world';
type Answer = { state: 'answered'; text: string; reads: ReadKind[]; requests: number };
const fields = ['serverProfileId', 'accountId', 'worldGenerationId', 'dimension', 'connectionEpoch', 'bodyEpoch'] as const;
const denied = () => new Error('player-readonly-unavailable');

function verifiedRead(call: ToolCall, value: ReadonlyToolResult): ReadKind {
  if (!value.ok) throw denied();
  const result = value.result;
  if (call.name === 'get_inventory' && 'status' in result && result.status === 'complete') return 'inventory';
  if (call.name === 'query_local_world' && 'cells' in result && result.cells.length > 0
    && result.cells.every(cell => cell.cell === 'free' || cell.cell === 'blocked')) return 'world';
  throw denied();
}

/** One consent, one runtime generation, no injected model, history, or observation source. */
export async function askPlayerReadonly(runtime: RuntimeAssembly, config: ReadonlyModelOptions, question: string,
  context: Record<string, string>, authorized: () => boolean, signal: AbortSignal): Promise<Answer> {
  try {
    const { bodyAdapter: body, bridge, control } = runtime;
    const generation = control.abortSignal;
    const active = AbortSignal.any([signal, generation]);
    const scope = { ...context };
    if (!body || typeof question !== 'string' || !question.trim() || Buffer.byteLength(question) > 1024
      || Object.keys(scope).length !== fields.length || !fields.every(k => typeof scope[k] === 'string' && scope[k]!.trim())) throw denied();
    const allowed = () => {
      const metadata = runtime.providerMetadata;
      return !active.aborted && control.abortSignal === generation && authorized() === true
        && runtime.runtimeProfile === minecraftProfile && runtime.bodyAdapter === body && runtime.bridge === bridge
        && runtime.inputsEnabled === false && !body.digBlock && !runtime.providerSession && !runtime.canonicalProviderPath
        && metadata.configured === false && metadata.networkEnabled === false && metadata.transport === 'unavailable'
        && runtime.session.state === 'running' && !control.pausedValue && !control.stoppingValue && !control.closedValue
        && fields.every(k => scope[k] === bridge.context[k]) && approvedMinecraft(bridge, body)
        && runtime.observationAvailable() && minecraftReady(bridge);
    };
    if (!allowed()) throw denied();
    let sample: WorldObservation | undefined;
    let executed: ReadonlyToolResult | undefined;
    let previous: ToolCall | undefined;
    const source = createBodyReadonlyFrameSource(body, frame => { sample = frame; });
    const identity = source.identity();
    if (!identity) throw denied();
    const current = () => allowed() && source.identity() === identity;
    const reads: ReadKind[] = [];
    const ids = new Set<string>();
    let readyToSend = false;
    // Called synchronously by the restricted transport after credential/TLS checks. A
    // newer peek may disqualify the pending frame, but never lends it a newer timestamp.
    const guard = () => {
      if (!readyToSend || !current()) return false;
      readyToSend = false;
      if (previous) {
        const latest = body.peek?.();
        if (!sample || !executed || !latest || latest.revision !== sample.revision
          || !currentBodyObservation(latest, body, bridge.context, false)
          || !currentBodyObservation(sample, body, bridge.context, false)
          || !minecraftBinding(sample, body, bridge.context)) return false;
        reads.push(verifiedRead(previous, executed));
        // Once dispatched, this sample is historical. The answer is checked against
        // current authority, not against the age of an already disclosed sample.
        sample = undefined;
        executed = undefined;
      }
      return !active.aborted;
    };
    const transport = createPlayerReadonlyProvider(config, guard, active);
    const checked: ModelProvider = {
      cancel: () => transport.provider.cancel(),
      async complete(messages, tools, requestSignal) {
        if (!current()) throw denied();
        if (previous) {
          const result = messages.at(-1)?.toolResult;
          if (!sample || !executed || result?.isError || result?.toolCallId !== previous.id
            || !isDeepStrictEqual(result.content, executed)) throw denied();
          verifiedRead(previous, executed);
        }
        readyToSend = true;
        const response = await raceAbort(transport.provider.complete(messages, tools, requestSignal), active);
        if (readyToSend || !current() || transport.requests() !== reads.length + 1) throw denied();
        const calls = response.toolCalls;
        if (calls?.length) {
          const call = calls[0]!;
          if (transport.requests() >= 3 || calls.length !== 1 || !call.id.trim() || ids.has(call.id) || !validPlayerCall(call)) throw denied();
          ids.add(call.id);
          previous = { ...call };
        }
        return response;
      },
    };
    const { response } = await runReadonlySession(checked, {
      identity: () => allowed() ? source.identity() : '',
      observe: () => { if (!current()) throw denied(); return source.observe(); },
    }, question.trim(), {}, result => { executed = result; });
    if (!current() || !reads.length || !response.text?.trim()) throw denied();
    return { state: 'answered', text: response.text, reads, requests: transport.requests() };
  } catch { throw denied(); }
}
