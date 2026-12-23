'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import DataTable from '../DataTable';
import IdChip from '../IdChip';
import CopyLink from '../CopyLink';
import LoadingImage from '../LoadingImage';
import NotFound from '../NotFound';
import { useQueryParam } from '../useQueryParam';
import { useTableState } from '../useTableState';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { ApiError } from '../../lib/api';
import { setParams } from '../../lib/deeplink';
import { allIdsOf, countsLine, displayName, facesApi, livePersonId, type ErasePreview, type GroupRow, type PersonCount } from '../../lib/faces-api';
import { personHref } from '../../lib/people-api';
import { field, muted } from '../people/parts';
import { usePeopleNames } from './usePeopleNames';

const COLUMNS = ['name', 'groups', 'photos', 'videos', 'id'] as const;
const DEFAULT_SORT = { id: 'photos', desc: true };
type Row = PersonCount & { name: string };

/** People who have a face group attached: search, sort, and open one person to see their groups. */
export default function NamedTab({ api, onOpen }: { api: ReturnType<typeof facesApi>; onOpen: (id: string) => void }) {
  const [person] = useQueryParam('person');
  return person ? <PersonFaces api={api} personId={person} onOpen={onOpen} /> : <PeopleTable api={api} />;
}

function PeopleTable({ api }: { api: ReturnType<typeof facesApi> }) {
  const table = useTableState({ sorts: ['name', 'groups', 'photos', 'videos'], columns: COLUMNS, dflt: DEFAULT_SORT });
  const [people, setPeople] = useState<PersonCount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [text, setText] = useState('');
  useEffect(() => {
    let live = true;
    setError(null);
    api.people().then((r) => live && setPeople(r.data)).catch((e) => live && setError(msg(e, 'Could not load the named faces.')));
    return () => {
      live = false;
    };
  }, [api, tries]);
  const { names } = usePeopleNames(api, (people ?? []).map((p) => p.person_id));
  const rows: Row[] = useMemo(() => {
    const t = text.trim().toLowerCase();
    return (people ?? []).map((p) => ({ ...p, name: displayName(p.person_id, names) })).filter((r) => !t || r.name.toLowerCase().includes(t) || r.person_id.startsWith(t));
  }, [people, names, text]);
  const columns = useMemo<ColumnDef<Row, any>[]>(
    () => [
      { id: 'name', header: 'Person', accessorFn: (r) => r.name.toLowerCase(), cell: ({ row: { original: r } }) => (
        <button type="button" onClick={() => setParams({ person: r.person_id }, 'push')} className="inline-flex min-h-11 items-center whitespace-nowrap font-medium underline underline-offset-2">{r.name}</button>) },
      { id: 'groups', header: 'Face groups', accessorFn: (r) => r.groups, cell: ({ row: { original: r } }) => <span>{r.groups}</span> },
      { id: 'photos', header: 'Photos', accessorFn: (r) => r.photos, cell: ({ row: { original: r } }) => <span>{r.photos}</span> },
      { id: 'videos', header: 'Videos', accessorFn: (r) => r.videos, cell: ({ row: { original: r } }) => <span>{r.videos}</span> },
      { id: 'id', header: 'Person ID', enableSorting: false, cell: ({ row: { original: r } }) => <span className="inline-block whitespace-nowrap"><IdChip id={r.person_id} label="Person ID" /></span> },
    ],
    []
  );
  return (
    <section className="grid gap-3" aria-label="Named faces">
      <p className={`text-sm ${muted}`}>People who have a face attached. Only confirmed photos are counted.</p>
      <label className="grid gap-1 text-sm font-medium">
        Search by name or person ID
        <input type="search" className={field} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
      </label>
      {error && (
        <>
          <Alert>{error}</Alert>
          <button type="button" onClick={() => setTries((n) => n + 1)} className={`${secondary} justify-self-start`}>Try again</button>
        </>
      )}
      <DataTable
        label="Named faces"
        data={rows}
        columns={columns}
        getRowId={(r) => r.person_id}
        sort={table.sort}
        onSort={table.setSort}
        hidden={table.hidden}
        onHidden={table.setHidden}
        page={table.page}
        onPage={table.setPage}
        busy={!people && !error}
        empty={<p role="status">{text ? 'Nobody matches.' : 'Nobody is named yet. Name a face on the To name tab.'}</p>}
      />
    </section>
  );
}

/** One person: their groups, and the one real delete. */
function PersonFaces({ api, personId, onOpen }: { api: ReturnType<typeof facesApi>; personId: string; onOpen: (id: string) => void }) {
  const [groups, setGroups] = useState<GroupRow[] | null>(null);
  const [error, setError] = useState<{ status: number; text: string } | null>(null);
  const [tries, setTries] = useState(0);
  const { names } = usePeopleNames(api, [personId]);
  useEffect(() => {
    let live = true;
    setError(null);
    api.groups({ state: 'named', person: personId }).then((r) => live && setGroups(r.data)).catch((e) => live && setError({ status: e instanceof ApiError ? e.status : 0, text: msg(e, 'Could not load this person.') }));
    return () => {
      live = false;
    };
  }, [api, personId, tries]);
  const live = livePersonId(personId, names);
  const back = () => setParams({ person: null }, 'push');
  if (error?.status === 400 || error?.status === 404) return <NotFound what="person" id={personId} backHref="/faces/?tab=named" backLabel="Back to named faces" />;
  return (
    <section className="grid gap-3" aria-label="One person's faces">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{displayName(personId, names)}</h2>
        <button type="button" onClick={back} className="min-h-11 px-3 font-medium underline">All named faces</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={personId} label="Person ID" showLabel />
        <CopyLink params={{ tab: 'named', person: personId }} />
        <a href={personHref(live)} className={`${secondary} inline-flex items-center`}>Open in People</a>
      </div>
      {live !== personId && <p className={`text-sm ${muted}`}>This person was merged into another record in People.</p>}
      {error && <Alert>{error.text}</Alert>}
      {groups && groups.length === 0 && <p role="status">No face groups are attached to this person.</p>}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
        {(groups ?? []).map((g) => (
          <li key={g.face_id} className="grid justify-items-start gap-1 rounded-lg border border-neutral-300 p-2 dark:border-neutral-700">
            <button type="button" onClick={() => onOpen(g.face_id)} aria-label={`Open face ${g.face_id}`} className="rounded-md">
              {g.thumb_url ? <LoadingImage src={g.thumb_url} alt="A face" className="size-24 rounded-md" /> : <div aria-hidden className="size-24 rounded-md bg-neutral-200 dark:bg-neutral-800" />}
            </button>
            <IdChip id={g.face_id} label="Face ID" />
            <span className={`text-sm ${muted}`}>{countsLine(g.photo_count, g.video_count)}{g.pending_count ? `, ${g.pending_count} to check` : ''}</span>
          </li>
        ))}
      </ul>
      <ErasePanel api={api} personId={personId} onDone={() => { setGroups([]); setTries((n) => n + 1); }} />
    </section>
  );
}

/** "Delete this person's face data": preview, type the number of groups, delete. Not undoable. */
function ErasePanel({ api, personId, onDone }: { api: ReturnType<typeof facesApi>; personId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [also, setAlso] = useState<string[]>([]);
  const [preview, setPreview] = useState<ErasePreview | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function look() {
    setBusy(true);
    setError(null);
    try {
      // Every id this person was known by in People (merged-away records), so no group is left behind.
      const merged = (await allIdsOf(api, personId)).filter((x) => x !== personId);
      setAlso(merged);
      setPreview((await api.erasePreview(personId, merged)).data);
      setOpen(true);
    } catch (e) {
      setError(msg(e, 'Could not check what would be deleted.'));
    } finally {
      setBusy(false);
    }
  }
  async function erase() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.erase(personId, Number(typed), also);
      // The server may hand a big delete to a background worker (202). Wait for it here, and say so.
      let status = r.data.status;
      for (let i = 0; i < 200 && status === 'applying'; i++) {
        await new Promise((res) => setTimeout(res, 3000));
        status = (await api.op(r.data.op_id)).data.status as typeof status;
      }
      if (status !== 'applied') throw new Error('still running');
      setDone('Deleted. The face groups and stored face records of this person are gone. The photos stay in the Library.');
      setOpen(false);
      setPreview(null);
      onDone();
    } catch (e) {
      setError(e instanceof ApiError && e.status >= 400 && e.status < 500 ? msg(e, 'Could not delete.') : 'The delete may still be running. Look under Recent changes in a minute; it finishes by itself.');
    } finally {
      setBusy(false);
    }
  }
  if (done) return <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900 dark:bg-green-950 dark:text-green-100">{done}</p>;
  return (
    <div className="mt-2 border-t border-neutral-200 pt-4 dark:border-neutral-800">
      {error && <Alert>{error}</Alert>}
      {!open ? (
        <BusyButton variant="danger" busy={busy} busyLabel="Checking…" onClick={() => void look()}>Delete this person&apos;s face data</BusyButton>
      ) : (
        preview && (
          <div role="alertdialog" aria-label="Delete this person's face data" className="grid gap-2 rounded-lg border border-red-700 p-3 dark:border-red-300">
            <p>
              This deletes <b>{preview.groups}</b> face group{preview.groups === 1 ? '' : 's'}, <b>{preview.photos}</b> photo{preview.photos === 1 ? '' : 's'} and <b>{preview.videos}</b> video{preview.videos === 1 ? '' : 's'} worth of faces and <b>{preview.rek_faces}</b> stored face record{preview.rek_faces === 1 ? '' : 's'}.
              The photos stay in the Library. It cannot be undone. Backups made earlier may keep a copy until they expire, and old copies of the small face pictures can stay in storage for up to 30 days.
            </p>
            {preview.mixed_groups > 0 && <Alert>{preview.mixed_groups} of these groups were also attached to another person at some time. Split those faces out first.</Alert>}
            <label className="grid gap-1 text-sm font-medium">
              Type {preview.groups} to confirm
              <input className={field} inputMode="numeric" value={typed} onChange={(e) => setTyped(e.target.value.trim())} autoComplete="off" />
            </label>
            <div className="flex flex-wrap gap-2">
              <BusyButton variant="danger" busy={busy} busyLabel="Deleting, this can take a few minutes…" disabled={typed !== String(preview.groups) || preview.mixed_groups > 0 || preview.groups === 0} onClick={() => void erase()}>Delete for good</BusyButton>
              <button type="button" disabled={busy} onClick={() => { setOpen(false); setTyped(''); }} className={secondary}>Cancel</button>
            </div>
          </div>
        )
      )}
    </div>
  );
}
