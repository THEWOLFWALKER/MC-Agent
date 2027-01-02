import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ModelMessage, ToolCall } from '../providers/scripted/index.js';

export const planTool = {
  name: 'set_subgoal',
  description: 'Record or adjust one proposed step under the current user intent. Plan only: never executes, grants permission, or edits the user goal. Start at expectedRevision 0 each user turn, then use the returned plan revision. Report it as proposed, not done.',
  parameters: { type: 'object', additionalProperties: false, required: ['expectedRevision', 'subgoal'], properties: {
    expectedRevision: { type: 'integer', minimum: 0 }, subgoal: { type: 'string', minLength: 1, maxLength: 240 },
  } },
};
const args = z.object({ expectedRevision: z.number().int().nonnegative().safe(),
  subgoal: z.string().trim().min(1).max(240).regex(/^[^\p{Cc}\p{Cf}]+$/u) }).strict();

type Plan = Readonly<{ kind: 'agent-plan'; revision: number; subgoal: string; executed: false; goalId?: string; goalRevision?: number }>;

/** One canonical user turn, never a durable goal or an action proposal. */
export class AgentGoalPlan {
  private value?: Plan;
  private call?: ToolCall;
  private expired = false;
  constructor(private readonly goalId?: string, private readonly goalRevision?: number) {}
  get latest() { return this.expired ? undefined : this.value; }
  /** Compaction may remove an earlier pair. Never promote its text into system instructions. */
  revisionIn(messages: readonly ModelMessage[]): number | 'expired' {
    if (!this.value) return 0;
    this.expired ||= !this.hasPair(messages, this.value);
    return this.expired ? 'expired' : this.value.revision;
  }
  private hasPair(messages: readonly ModelMessage[], plan: Plan): boolean {
    const call = this.call;
    if (!call) return false;
    let found = false, paired = false;
    // History is ordered; tool results in a batch can arrive in any order.
    // Never look through a newer user intent or accept an ambiguous id.
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (message.role === 'user') return paired;
      if (message.role === 'tool') {
        if (message.toolResult?.toolCallId !== call.id) continue;
        if (found || message.toolResult.isError || !isDeepStrictEqual(message.toolResult.content,
          { callId: call.id, name: planTool.name, ok: true, result: plan })) return false;
        found = true;
      } else {
        for (const candidate of message.toolCalls ?? []) {
          if (candidate.id !== call.id) continue;
          if (message.role !== 'assistant' || !found || paired || !isDeepStrictEqual(candidate, call)) return false;
          paired = true;
        }
        if (found && !paired) return false;
      }
    }
    return false;
  }
  update(call: ToolCall) {
    const base = { callId: call.id, name: call.name };
    if (this.expired) return { ...base, ok: false, error: 'plan-expired' };
    let input: unknown;
    try { input = JSON.parse(call.arguments); } catch { return { ...base, ok: false, error: 'invalid-json-arguments' }; }
    const parsed = args.safeParse(input);
    if (!parsed.success) return { ...base, ok: false, error: 'invalid-tool-arguments' };
    const revision = this.value?.revision ?? 0;
    if (parsed.data.expectedRevision !== revision) return { ...base, ok: false, error: 'plan-revision-conflict', result: { revision } };
    this.call = { ...call };
    this.value = Object.freeze({ kind: 'agent-plan', revision: revision + 1, subgoal: parsed.data.subgoal, executed: false,
      ...(this.goalId ? { goalId: this.goalId, goalRevision: this.goalRevision } : {}) });
    return { ...base, ok: true, result: this.value };
  }
}
