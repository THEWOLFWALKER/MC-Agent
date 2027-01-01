import { z } from 'zod';

const tool = 'propose_dirt_gain';

/** No runtime, history, inventory, request ID or action plan crosses this boundary. */
export function commissionBody(question: string, model: string, maxTokens: number) {
  if (typeof question !== 'string' || !question.trim() || Buffer.byteLength(question) > 1024
    || Buffer.from(question).toString('utf8') !== question) throw new Error('invalid-question');
  return {
    model, max_tokens: maxTokens,
    messages: [
      { role: 'system', content: 'Classify the player request. Only if it clearly requests obtaining one additional dirt item and nothing else, propose that goal with a single empty-argument tool call and no text. Otherwise decline in text without tools. Never claim to have acted.' },
      { role: 'user', content: question },
    ],
    tools: [{ type: 'function', function: {
      name: tool, description: 'Propose gaining one more dirt item for separate player review. Does not authorize or perform any action.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    } }],
  };
}

// Validate the original choice, not a canonicalized or stripped assistant message.
const decision = z.object({
  index: z.literal(0).optional(), logprobs: z.null().optional(),
  finish_reason: z.enum(['stop', 'tool_calls']),
  message: z.object({
    role: z.literal('assistant'), content: z.string().nullish(), refusal: z.null().optional(),
    reasoning_content: z.null().optional(), function_call: z.null().optional(),
    tool_calls: z.array(z.object({
      id: z.string().refine(value => Boolean(value.trim())), type: z.literal('function'),
      function: z.object({ name: z.literal(tool), arguments: z.string().regex(/^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/) }).strict(),
    }).strict()).max(1).nullish(),
  }).strict(),
}).strict();

const rejected = new WeakMap<object, 'choice' | 'semantic'>();
export function decisionBoundary(error: unknown) {
  return typeof error === 'object' && error !== null ? rejected.get(error) : undefined;
}
function invalid(boundary: 'choice' | 'semantic', error: Error = new Error('invalid-choice')): never {
  rejected.set(error, boundary);
  throw error;
}

export function commissionDecision(raw: unknown): 'proposed' | 'declined' {
  const parsed = z.object({ choices: z.tuple([decision]) }).safeParse(raw);
  if (!parsed.success) invalid('choice', parsed.error);
  const { choices: [choice] } = parsed.data;
  const { message, finish_reason } = choice;
  if (Buffer.byteLength(JSON.stringify(choice)) > 2048) invalid('choice');
  if (finish_reason === 'stop' && !message.tool_calls?.length && message.content?.trim()) return 'declined';
  if (finish_reason === 'tool_calls' && message.tool_calls?.length === 1 && !message.content) return 'proposed';
  invalid('semantic');
}
