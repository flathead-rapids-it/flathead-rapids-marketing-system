'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import DataTable from '../DataTable';
import IdChip from '../IdChip';
import { useTableState } from '../useTableState';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { ApiError } from '../../lib/api';
import { GROUP_PAGE, REFUSAL, displayName, facesApi, opLabel, type OpList, type OpRow } from '../../lib/faces-api';
import { muted } from '../people/parts';
import { usePeopleNames } from './usePeopleNames';

const COLUMNS = ['when', 'what', 'who', 'count', 'undo', 'id'] as const;
const DEFAULT_SORT = { id: 'when', desc: true };

/** Every merge, split, naming and delete, newest first. Undo works on a change that nothing newer touched. */
export default function ChangesTab({ api, onOpen }: { api: ReturnType<typeof facesApi>; onOpen: (id: string) => void }) {
  const table = useTableState({ sorts: ['when'], columns: COLUMNS, dflt: DEFAULT_SORT });
  const [list, setList] = useState<OpList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tries, setTries] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError(null);
    api
      .ops(table.page * GROUP_PAGE)
      .then((r) => live && setList(r))
      .catch((e) => live && setError(msg(e, 'Could not load the changes.')))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [api, table.page, tries]);

  const rows = list?.data ?? [];
  const { names } = usePeopleNames(api, rows.map((r) => r.person_id));

  async function undo(op: OpRow) {
    if (working) return;
    setWorking(op.id);
    setError(null);
    try {
      const r = await api.undo(op.id);
      setNotice(`Undone. ${r.data.moved} photo${r.data.moved === 1 ? '' : 's'} went back${r.data.skipped ? `, ${r.data.skipped} no longer exist` : ''}.`);
      setTries((n) => n + 1);
    } catch (e) {
      setError(e instanceof ApiError && e.code && REFUSAL[e.code] ? REFUSAL[e.code] : msg(e, 'Could not undo this change.'));
    } finally {
      setWorking(null);
    }
  }

  const columns = useMemo<ColumnDef<OpRow, any>[]>(
    () => [
      { id: 'when', header: 'When', enableSorting: false, cell: ({ row: { original: o } }) => <span className="whitespace-nowrap">{new Date(o.at).toLocaleString('en-US')}</span> },
      {
        id: 'what', header: 'What', enableSorting: false,
        cell: ({ row: { original: o } }) => (
          <span className="grid min-w-44 gap-1">
            <span className="font-medium">{opLabel(o.kind)}{o.person_id ? `: ${displayName(o.person_id, names)}` : ''}</span>
            <span className="flex flex-wrap gap-1">
              {o.faces.slice(0, 3).map((f) => (
                <button key={f.face_id} type="button" onClick={() => onOpen(f.face_id)} className="min-h-11 whitespace-nowrap rounded-md border border-neutral-300 px-2 text-sm underline dark:border-neutral-700">
                  Open face {f.face_id.slice(0, 8)}
                </button>
              ))}
            </span>
          </span>
        ),
      },
      { id: 'who', header: 'By', enableSorting: false, cell: ({ row: { original: o } }) => <span className="whitespace-nowrap">{o.by ?? 'Unknown'}</span> },
      { id: 'count', header: 'Photos', enableSorting: false, cell: ({ row: { original: o } }) => <span>{o.count || ''}</span> },
      {
        id: 'undo', header: 'Undo', enableSorting: false,
        cell: ({ row: { original: o } }) =>
          o.status === 'undone' ? <span className={muted}>Undone</span>
          : o.can_undo ? <BusyButton variant="secondary" busy={working === o.id} busyLabel="Undoing…" onClick={() => void undo(o)}>Undo</BusyButton>
          : <span className={`text-sm ${muted}`}>{o.kind === 'person_erase' ? 'Cannot be undone' : o.kind === 'confirm' ? '' : 'Newer change in the way, or too old'}</span>,
      },
      { id: 'id', header: 'Change ID', enableSorting: false, cell: ({ row: { original: o } }) => <span className="inline-block whitespace-nowrap"><IdChip id={o.id} label="Change ID" /></span> },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [names, working, onOpen]
  );

  return (
    <section className="grid gap-3" aria-label="Recent changes">
      <p className={`text-sm ${muted}`}>Every merge, split, naming and delete. Undo the newest first: a change that something newer touched has to wait.</p>
      {notice && <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-100">{notice}</p>}
      {error && (
        <>
          <Alert>{error}</Alert>
          <button type="button" onClick={() => setTries((n) => n + 1)} className={`${secondary} justify-self-start`}>Try again</button>
        </>
      )}
      <DataTable
        label="Recent changes"
        data={rows}
        columns={columns}
        getRowId={(o) => o.id}
        sort={table.sort}
        onSort={table.setSort}
        hidden={table.hidden}
        onHidden={table.setHidden}
        page={table.page}
        onPage={table.setPage}
        pageSize={GROUP_PAGE}
        total={list?.total ?? 0}
        busy={busy}
        empty={<p role="status">No changes yet.</p>}
      />
    </section>
  );
}
