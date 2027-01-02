import { redact } from '../diagnostics/redaction.js';

export const goalIdLimit = 96;
export const goalTextLimit = 1024;

// UTF-16 units, matching JS string slicing. Redaction can expand short values;
// never truncate the end of an operator's instruction to fit a model request.
export function goalFieldAcceptable(value: unknown, limit: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && String(redact(value)).length <= limit;
}
