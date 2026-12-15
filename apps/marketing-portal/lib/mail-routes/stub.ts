// Old route -> new route for the thin stub pages (design section 11). Pure, so it tests in node.
// A stub maps only the values it knows. A value it does not know is NOT redirected: the stub stays and says so.

export type StubSpec = {
  /** The new page (a route constant). */
  to: string;
  /** Params copied as they are (id, size, layout, page ...). */
  keep?: string[];
  /** Params copied under a new name, value unchanged (content -> template). */
  rename?: Record<string, string>;
  /** Params whose value is translated. A value not in `map` is unknown. `to` is the new param name. */
  values?: Record<string, { to: string; map: Record<string, string> }>;
};

export type StubResult = { ok: true; href: string } | { ok: false };

/** Every param the spec does not list is dropped. An unknown value in `values` makes the whole link unmatched. */
export function stubTarget(search: string, spec: StubSpec): StubResult {
  const from = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const k of spec.keep ?? []) {
    const v = from.get(k);
    if (v !== null) out.set(k, v);
  }
  for (const [old, now] of Object.entries(spec.rename ?? {})) {
    const v = from.get(old);
    if (v !== null) out.set(now, v);
  }
  for (const [old, rule] of Object.entries(spec.values ?? {})) {
    const v = from.get(old);
    if (v === null) continue;
    if (!Object.prototype.hasOwnProperty.call(rule.map, v)) return { ok: false };
    out.set(rule.to, rule.map[v]);
  }
  const q = out.toString();
  return { ok: true, href: q ? `${spec.to}?${q}` : spec.to };
}
