// Merge tags and slots.
//
// Two stages, so what is previewed is what is sent:
//   1. fillSlots (when a content version is rendered): the staff's words go into the layout. {{slot:x}} is one line of
//      text, {{slot_p:x}} is paragraphs (blank line = new paragraph). [[if:x]]...[[/if:x]] is kept only when slot x has text.
//   2. fillMerge (per recipient, at send or preview): {{first_name|there}}, {{player_first_names}},
//      {{unsubscribe_url}}. [[ifmerge:x]]...[[/ifmerge:x]] is dropped when the recipient has no value for x. No layout uses it now;
//      it stays so an older saved layout still renders (an old coach_name block is always dropped: there is no coach value).
// Nothing is inserted twice: each stage is one pass, so a value that looks like a tag is not expanded again.

export const MERGE_TAGS = ['first_name', 'player_first_names', 'unsubscribe_url'] as const;
export type MergeTag = (typeof MERGE_TAGS)[number];
export type MergeValues = Partial<Record<MergeTag, string>>;

const TAG_RE = /\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/g;

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** "Joey", "Joey and Sam", "Joey, Sam and Alex". */
export function joinNames(names: string[]): string {
  const n = names.map((x) => x.trim()).filter(Boolean);
  if (n.length <= 1) return n[0] ?? '';
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

/** Every merge tag used in a text, with its fallback (undefined when none). */
export function mergeTagsIn(s: string): { name: string; fallback?: string }[] {
  return [...s.matchAll(TAG_RE)].map((m) => ({ name: m[1], fallback: m[2] }));
}

export function slotNamesIn(s: string): string[] {
  return [...new Set([...s.matchAll(/\{\{slot(?:_p)?:([a-z_]+)\}\}/g)].map((m) => m[1]))];
}

function paragraphs(v: string): string {
  return v.split(/\n{2,}/).map((p) => esc(p.trim()).replace(/\n/g, '<br/>')).filter(Boolean).join('</p><p style="margin:8px 0">');
}

/** Stage 1. Values are escaped. A slot with no text is an empty string. */
export function fillSlots(mjml: string, slots: Record<string, string>): string {
  const has = (n: string) => typeof slots[n] === 'string' && slots[n].trim() !== '';
  const kept = mjml.replace(/\[\[if:([a-z_]+)\]\]([\s\S]*?)\[\[\/if:\1\]\]/g, (_m, name: string, inner: string) => (has(name) ? inner : ''));
  return kept.replace(/\{\{slot(_p)?:([a-z_]+)\}\}/g, (_m, p: string | undefined, name: string) => {
    const v = has(name) ? slots[name].trim() : '';
    return p ? paragraphs(v) : esc(v);
  });
}

/** Stage 2. `html` true escapes the values (HTML and subject lines in HTML); false leaves them raw (plain text part). */
export function fillMerge(s: string, values: MergeValues, html: boolean): string {
  const val = (n: string) => (typeof (values as any)[n] === 'string' ? ((values as any)[n] as string).trim() : '');
  const kept = s.replace(/\[\[ifmerge:([a-z_]+)\]\]([\s\S]*?)\[\[\/ifmerge:\1\]\]/g, (_m, name: string, inner: string) => (val(name) ? inner : ''));
  return kept.replace(TAG_RE, (whole, name: string, fallback: string | undefined) => {
    if (!(MERGE_TAGS as readonly string[]).includes(name)) return whole;
    const v = val(name) || (fallback ?? '').trim();
    return html ? esc(v) : v;
  });
}
