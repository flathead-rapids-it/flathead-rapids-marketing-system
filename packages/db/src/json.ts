/**
 * Aurora DSQL has no array columns, so lists of text (roles, tags, allowed uses) are
 * stored as JSONB. A text[] column used to guarantee "a list of text". JSONB accepts
 * anything, so every write must pass through this check first.
 */
export class InvalidListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidListError';
  }
}

export interface ListRules {
  /** Name used in the error message, for example "tags". */
  label?: string;
  /** Most items allowed. Default 50. */
  max?: number;
  /** Longest item, in characters. Default 100. */
  maxLength?: number;
  /** If given, every item must be one of these. */
  allowed?: readonly string[];
}

/**
 * Checks a list of text and returns it as JSON text, ready to pass as a JSONB parameter.
 * Trims items, drops duplicates, keeps order. Throws InvalidListError on bad input.
 */
export function jsonList(value: unknown, rules: ListRules = {}): string {
  const { label = 'value', max = 50, maxLength = 100, allowed } = rules;

  if (!Array.isArray(value)) throw new InvalidListError(`${label} must be a list`);
  if (value.length > max) throw new InvalidListError(`${label} can have at most ${max} items`);

  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new InvalidListError(`${label} must contain only text`);
    const trimmed = item.trim();
    if (trimmed.length === 0) throw new InvalidListError(`${label} cannot contain empty items`);
    if (trimmed.length > maxLength) throw new InvalidListError(`${label} items can be at most ${maxLength} characters`);
    if (allowed && !allowed.includes(trimmed)) throw new InvalidListError(`${label} has an item that is not allowed: ${trimmed}`);
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return JSON.stringify(out);
}
