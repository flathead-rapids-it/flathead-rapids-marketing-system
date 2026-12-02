// A small validator for the JSON Schema subset used in schemas.ts: type (name or list), enum, const,
// minimum/maximum, minLength/maxLength, minItems/maxItems, properties, required,
// additionalProperties:false and oneOf. No dependency, because the package must run in a browser too.

type Schema = Record<string, any>;

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeOk(want: string, v: unknown): boolean {
  const got = typeOf(v);
  return got === want || (want === 'number' && got === 'integer');
}

/** Returns a list of "path: problem" strings. Empty means valid. Stops after 20 problems. */
export function validate(schema: Schema, value: unknown, path = '$', out: string[] = []): string[] {
  if (out.length >= 20) return out;
  const fail = (m: string) => out.push(`${path}: ${m}`);

  if (schema.oneOf) {
    const results = schema.oneOf.map((s: Schema) => validate(s, value, path, []));
    if (!results.some((r: string[]) => r.length === 0)) fail(`matches none of the allowed shapes (${results[0][0] ?? ''})`);
    return out;
  }
  if ('const' in schema && value !== schema.const) return fail(`must be ${JSON.stringify(schema.const)}`), out;
  if (schema.enum && !schema.enum.includes(value)) return fail(`must be one of ${schema.enum.join(', ')}`), out;
  if (schema.type) {
    const types: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeOk(t, value))) return fail(`must be ${types.join(' or ')}`), out;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('must be finite');
    if (schema.minimum !== undefined && value < schema.minimum) fail(`must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`must be at most ${schema.maximum}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) fail('is too short');
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail('is too long');
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`needs at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(`has more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, `${path}[${i}]`, out));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (obj[k] === undefined) fail(`is missing "${k}"`);
    const props: Schema = schema.properties ?? {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue; // JSON drops it, so it is absent
      if (props[k]) validate(props[k], v, `${path}.${k}`, out);
      else if (schema.additionalProperties === false) fail(`has an unknown field "${k}"`);
    }
  }
  return out;
}
