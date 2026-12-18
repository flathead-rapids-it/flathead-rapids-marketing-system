// What a data table keeps in the address bar, so a link shows the same sort, page and columns: ?sort=name&dir=desc&page=2&hide=phone,added
// Pure, so it tests in node. `prefix` lets two tables share one page (?hsort=...).

export interface SortState { id: string; desc: boolean }

export const parseSort = (sort: string | null, dir: string | null, allowed: readonly string[], dflt: SortState): SortState =>
  sort && allowed.includes(sort) ? { id: sort, desc: dir === 'desc' } : dflt;

/** null (no param) = the table's own default; "none" = every column shown. Unknown names are dropped. */
export function parseHidden(v: string | null, allowed: readonly string[], dflt: readonly string[]): string[] {
  if (v === null) return [...dflt];
  if (v === 'none') return [];
  return v.split(',').filter((c) => allowed.includes(c));
}
export const hiddenParam = (hidden: readonly string[], dflt: readonly string[]): string | null => {
  const a = [...hidden].sort().join(',');
  if (a === [...dflt].sort().join(',')) return null;
  return a || 'none';
};

export const parsePage = (v: string | null): number => Math.max(0, Number.parseInt(v ?? '0', 10) || 0);

/** The params for one table state. Defaults leave the address clean. */
export function tableParams(p: string, s: { sort: SortState; dflt: SortState; page: number; hidden: readonly string[]; hiddenDefault: readonly string[] }): Record<string, string | null> {
  const isDefault = s.sort.id === s.dflt.id && s.sort.desc === s.dflt.desc;
  return {
    [`${p}sort`]: isDefault ? null : s.sort.id,
    [`${p}dir`]: isDefault || !s.sort.desc ? null : 'desc',
    [`${p}page`]: s.page ? String(s.page) : null,
    [`${p}hide`]: hiddenParam(s.hidden, s.hiddenDefault),
  };
}
