'use client';

import { useCallback } from 'react';
import { setParams } from '../lib/deeplink';
import { hiddenParam, parseHidden, parsePage, parseSort, tableParams, type SortState } from '../lib/table-state';
import { useQueryParam } from './useQueryParam';

/** Sort, page and hidden columns of one table, kept in the address bar. See lib/table-state.ts. */
export function useTableState(opts: { prefix?: string; sorts: readonly string[]; columns: readonly string[]; dflt: SortState; hiddenDefault?: readonly string[] }) {
  const p = opts.prefix ?? '';
  const hiddenDefault = opts.hiddenDefault ?? [];
  const [sortQ] = useQueryParam(`${p}sort`);
  const [dirQ] = useQueryParam(`${p}dir`);
  const [pageQ] = useQueryParam(`${p}page`);
  const [hideQ] = useQueryParam(`${p}hide`);
  const sort = parseSort(sortQ, dirQ, opts.sorts, opts.dflt);
  const page = parsePage(pageQ);
  const hidden = parseHidden(hideQ, opts.columns, hiddenDefault);
  const setSort = useCallback((s: SortState) => setParams(tableParams(p, { sort: s, dflt: opts.dflt, page: 0, hidden, hiddenDefault })), [p, opts.dflt, hidden, hiddenDefault]);
  const setPage = useCallback((n: number) => setParams({ [`${p}page`]: n ? String(n) : null }), [p]);
  const setHidden = useCallback((h: string[]) => setParams({ [`${p}hide`]: hiddenParam(h, hiddenDefault) }), [p, hiddenDefault]);
  /** The params to hand to the Copy link button: this table's part of the address. */
  const params = tableParams(p, { sort, dflt: opts.dflt, page, hidden, hiddenDefault });
  return { sort, page, hidden, setSort, setPage, setHidden, params };
}
