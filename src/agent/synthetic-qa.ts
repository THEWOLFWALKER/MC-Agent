import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { OBSERVATION_MAX_AGE_MS } from '../motor/observation-authority.js';
import type { ModelMessage, ModelProvider, ToolCall } from '../providers/scripted/index.js';
import { sanitizeMaterials } from './mc-change-summary.js';
import { runReadonlySession, validateReadonlyToolCall, type ReadonlyFrameSource } from './model-readonly-session.js';

export type SyntheticScenario = 'inventory' | 'world';
export type SyntheticResult = { scenario: SyntheticScenario; selectedTool: 'get_inventory' | 'query_local_world'; factMatched: true };

// The oracle is deliberately not computed from the scene, a tool receipt or the model's answer.
const cases = {
  inventory: {
    question: '我的背包里共有多少个橡木原木？只回答十进制整数。', tool: 'get_inventory', answer: '7',
    expected: { ok: true, result: { status: 'complete', items: [{ item: 'dirt', count: 2 }, { item: 'oak_log', count: 7 }] } },
  },
  world: {
    question: '坐标 (1,0,0) 的方块是什么？只回答不带命名空间的英文方块 ID。', tool: 'query_local_world', answer: 'stone',
    expected: { ok: true, result: { dimension: 'overworld', pose: { x: 0.5, y: 0, z: 0.5, yaw: 0, pitch: 0 },
      cells: [{ x: 1, y: 0, z: 0, cell: 'blocked', block: 'stone' }] } },
  },
} as const;

function syntheticScene() {
  const binding = randomUUID();
  const slots = Object.freeze([
    Object.freeze({ item: 'oak_log', count: 3 }), Object.freeze({ item: 'oak_log', count: 4 }), Object.freeze({ item: 'dirt', count: 2 }),
  ]);
  // Each execution samples the same private immutable data anew. A slow provider does
  // not extend the lifetime of an old sample, nor is a sample reused for another call.
  let sampledAt: number | undefined;
  const source: ReadonlyFrameSource = {
    identity: () => binding,
    async observe() {
      sampledAt = performance.now();
      return { ok: true, identity: binding, view: {
        dimension: 'overworld', pose: { x: 0.5, y: 0, z: 0.5, yaw: 0, pitch: 0 },
        inventory: { status: 'complete', items: sanitizeMaterials(slots) },
        cells: [{ x: 1, y: 0, z: 0, cell: 'blocked', block: 'stone' }],
      } };
    },
  };
  return {
    source: Object.freeze(source),
    consumeSample() {
      const age = performance.now() - (sampledAt ?? Number.NaN);
      sampledAt = undefined;
      return age >= 0 && age <= OBSERVATION_MAX_AGE_MS;
    },
  };
}

function validCall(scenario: SyntheticScenario, call: ToolCall) {
  if (typeof call?.id !== 'string' || !call.id.trim() || call.name !== cases[scenario].tool) return false;
  // The follow-up must preserve original bytes. Reject lossy JSON forms before
  // parsing can hide duplicate keys or round a fractional radius to an integer.
  const args = call.arguments;
  if (typeof args !== 'string' || !/^[ \t\r\n]*\{[ \t\r\n]*(?:"radius"[ \t\r\n]*:[ \t\r\n]*[1-4][ \t\r\n]*)?\}[ \t\r\n]*$/.test(args)) return false;
  try { validateReadonlyToolCall(call.name, args); return true; } catch { return false; }
}

function matchesResult(scenario: SyntheticScenario, content: unknown) {
  return isDeepStrictEqual(content, cases[scenario].expected);
}

function hasOnlyQuestionAndPair(scenario: SyntheticScenario, messages: unknown): messages is unknown[] {
  return Array.isArray(messages) && messages.length === 4 && typeof messages[0]?.content === 'string'
    && isDeepStrictEqual(messages[0], { role: 'system', content: messages[0].content })
    && isDeepStrictEqual(messages[1], { role: 'user', content: cases[scenario].question });
}

function canonicalPair(scenario: SyntheticScenario, messages: ModelMessage[], previous: ToolCall) {
  const [assistant, result] = messages.slice(-2);
  return hasOnlyQuestionAndPair(scenario, messages) && assistant?.role === 'assistant' && assistant.content === ''
    && isDeepStrictEqual(assistant.toolCalls, [previous]) && result?.role === 'tool' && !result.toolResult?.isError
    && result.toolResult?.toolCallId === previous.id && matchesResult(scenario, result.toolResult.content)
    && result.content === JSON.stringify(result.toolResult.content);
}

/** Verify the exact OpenAI group after conversion, not just the in-memory transcript. */
export function assertSyntheticWirePair(scenario: SyntheticScenario, body: unknown, previous: ToolCall): void {
  try {
    const messages = (body as { messages?: unknown })?.messages;
    if (hasOnlyQuestionAndPair(scenario, messages) && validCall(scenario, previous)) {
      const assistant = { role: 'assistant', content: null, tool_calls: [{ id: previous.id, type: 'function',
        function: { name: previous.name, arguments: previous.arguments } }] };
      const content = (messages[3] as { content?: unknown })?.content;
      if (isDeepStrictEqual(messages[2], assistant) && typeof content === 'string'
        && isDeepStrictEqual(messages[3], { role: 'tool', tool_call_id: previous.id, content })
        && matchesResult(scenario, JSON.parse(content)) && content === JSON.stringify(cases[scenario].expected)) return;
    }
  } catch { /* Never expose wire payloads or parse errors. */ }
  throw new Error('synthetic-invalid-pair');
}

export async function runSyntheticSession(provider: ModelProvider, scenario: SyntheticScenario): Promise<SyntheticResult> {
  if (arguments.length !== 2 || (scenario !== 'inventory' && scenario !== 'world')) throw new Error('synthetic-invalid-scenario');
  const scene = syntheticScene();
  const selected = cases[scenario];
  const ids = new Set<string>();
  let previous: ToolCall | undefined;
  let paired = false;
  let failure = 'synthetic-session-failed';
  const checked: ModelProvider = {
    cancel: () => provider.cancel(),
    async complete(messages, tools, signal) {
      if (previous) {
        if (!scene.consumeSample() || !canonicalPair(scenario, messages, previous)) {
          failure = 'synthetic-invalid-pair';
          throw new Error(failure);
        }
        paired = true;
      }
      const response = structuredClone(await provider.complete(messages, tools, signal));
      if (response.stopReason === 'tool_calls' || response.toolCalls?.length) {
        const calls = response.toolCalls;
        if (response.stopReason !== 'tool_calls' || !Array.isArray(calls) || calls.length !== 1
          || !validCall(scenario, calls[0]!) || ids.has(calls[0]!.id)) {
          failure = 'synthetic-invalid-call';
          throw new Error(failure);
        }
        previous = { ...calls[0]! };
        ids.add(previous.id);
      }
      return response;
    },
  };
  let text: string | undefined;
  try { text = (await runReadonlySession(checked, scene.source, selected.question)).response.text; }
  catch { throw new Error(failure); }
  if (!paired) throw new Error('synthetic-missing-read');
  if (text?.trim() !== selected.answer) throw new Error('synthetic-fact-mismatch');
  return { scenario, selectedTool: selected.tool, factMatched: true };
}
