'use client';

// One data table for every list in the portal, built on TanStack Table (headless: it does sorting, paging and column visibility;
// this file only draws it). What it gives every list:
//  - sortable column headers (click: ascending, again: descending), with aria-sort
//  - a sticky header and a pinned first column, so on a phone the table scrolls sideways and the name stays in view
//  - a column chooser, paging with "rows 1-50 of N", a row that opens its page when clicked (the first cell is a real link too)
//  - a spinner while loading, an empty state the page supplies
// Sort, page and hidden columns are controlled by the page (see useTableState), so they live in the address bar.
// `total` set  = the server sorts and pages (data is one page). `total` unset = this table sorts and pages `data` itself.
import { flexRender, getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table';
import type { ReactNode } from 'react';
import Wait from './Wait';
import { secondary } from './ui';
import type { SortState } from '../lib/table-state';

export const PAGE_ROWS = 50;
const muted = 'text-neutral-600 dark:text-neutral-400';

export interface DataTableProps<T> {
  label: string;
  data: T[];
  /** `header` must be a string (the column chooser shows it). `enableSorting: false` turns sorting off for a column. A table that sorts its own rows (no `total`) needs an `accessorFn` on each sortable column. */
  columns: ColumnDef<T, any>[];
  getRowId: (row: T) => string;
  rowHref?: (row: T) => string;
  sort: SortState;
  onSort: (s: SortState) => void;
  hidden: string[];
  onHidden: (h: string[]) => void;
  page: number;
  onPage: (p: number) => void;
  pageSize?: number;
  total?: number;
  busy?: boolean;
  empty: ReactNode;
  /** The first column stays in view while the rest scrolls sideways (default true). */
  pinFirst?: boolean;
}

const INTERACTIVE = 'a, button, input, select, textarea, summary, label';

export default function DataTable<T>({ label, data, columns, getRowId, rowHref, sort, onSort, hidden, onHidden, page, onPage, pageSize = PAGE_ROWS, total, busy = false, empty, pinFirst = true }: DataTableProps<T>) {
  const server = total !== undefined;
  const sorting: SortingState = [{ id: sort.id, desc: sort.desc }];
  const table = useReactTable({
    data, columns, getRowId,
    state: {
      sorting,
      columnVisibility: Object.fromEntries(hidden.map((h) => [h, false])),
      pagination: { pageIndex: server ? 0 : page, pageSize },
    },
    manualSorting: server,
    manualPagination: server,
    pageCount: server ? Math.max(1, Math.ceil((total ?? 0) / pageSize)) : undefined,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: server ? undefined : getSortedRowModel(),
    getPaginationRowModel: server ? undefined : getPaginationRowModel(),
    enableSortingRemoval: false,
  });

  const count = server ? total! : data.length;
  const rows = table.getRowModel().rows;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const first = count === 0 ? 0 : page * pageSize + 1;
  const last = Math.min(count, page * pageSize + (server ? data.length : rows.length));
  const leaves = table.getAllLeafColumns();
  const nameOf = (c: { columnDef: { header?: unknown }; id: string }) => (typeof c.columnDef.header === 'string' ? c.columnDef.header : c.id);

  if (!rows.length && !busy) return <>{empty}</>;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`text-sm ${muted}`} aria-live="polite">{busy && !rows.length ? 'Loading…' : `Rows ${first} to ${last} of ${count}`}</p>
        <details className="relative">
          <summary className={`${secondary} inline-flex cursor-pointer list-none items-center`}>Columns</summary>
          <div className="absolute right-0 z-30 mt-1 grid min-w-52 gap-0 rounded-lg border border-neutral-300 bg-white p-2 shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
            {leaves.map((c, i) => (
              <label key={c.id} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-5" checked={c.getIsVisible()} disabled={i === 0 && pinFirst}
                  onChange={(e) => onHidden(e.target.checked ? hidden.filter((h) => h !== c.id) : [...hidden, c.id])} />
                {nameOf(c)}
              </label>
            ))}
          </div>
        </details>
      </div>
      <div className="relative max-h-[70vh] overflow-auto rounded-lg border border-neutral-300 dark:border-neutral-700">
        {busy && <div className="sticky left-0 top-0 z-30"><Wait active message="Updating" reserve={false} scroll={false} /></div>}
        <table aria-label={label} aria-busy={busy || undefined} className="w-full min-w-[40rem] border-separate border-spacing-0 text-left text-sm">
          <thead>
            {table.getHeaderGroups().map((g) => (
              <tr key={g.id}>
                {g.headers.map((h, i) => {
                  const dir = sort.id === h.column.id ? (sort.desc ? 'descending' : 'ascending') : 'none';
                  const pinned = pinFirst && i === 0;
                  return (
                    <th key={h.id} scope="col" aria-sort={h.column.columnDef.enableSorting !== false ? dir : undefined}
                      className={`sticky top-0 border-b border-neutral-300 bg-neutral-100 px-3 py-0 font-semibold dark:border-neutral-700 dark:bg-neutral-800 ${pinned ? 'left-0 z-20' : 'z-10'}`}>
                      {h.column.columnDef.enableSorting !== false ? (
                        <button type="button" className="inline-flex min-h-11 items-center gap-1 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-brand"
                          onClick={() => onSort({ id: h.column.id, desc: sort.id === h.column.id ? !sort.desc : false })}>
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          <span aria-hidden className="w-3 text-xs">{dir === 'ascending' ? '▲' : dir === 'descending' ? '▼' : ''}</span>
                        </button>
                      ) : <span className="inline-flex min-h-11 items-center whitespace-nowrap">{flexRender(h.column.columnDef.header, h.getContext())}</span>}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {rows.map((r) => {
              const href = rowHref?.(r.original);
              return (
                <tr key={r.id} className={`group ${href ? 'cursor-pointer' : ''} hover:bg-neutral-50 dark:hover:bg-neutral-900`}
                  onClick={href ? (e) => { if (!(e.target as HTMLElement).closest(INTERACTIVE)) window.location.assign(href); } : undefined}>
                  {r.getVisibleCells().map((c, i) => (
                    <td key={c.id} className={`border-b border-neutral-200 px-3 py-1 align-middle dark:border-neutral-800 ${pinFirst && i === 0 ? 'sticky left-0 z-[5] bg-white group-hover:bg-neutral-50 dark:bg-neutral-950 dark:group-hover:bg-neutral-900' : ''}`}>
                      {flexRender(c.column.columnDef.cell, c.getContext())}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav aria-label={`${label} pages`} className="flex flex-wrap items-center gap-2">
          <button type="button" className={secondary} disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</button>
          <span className={`text-sm ${muted}`}>Page {page + 1} of {pages}</span>
          <button type="button" className={secondary} disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>Next</button>
        </nav>
      )}
    </div>
  );
}
