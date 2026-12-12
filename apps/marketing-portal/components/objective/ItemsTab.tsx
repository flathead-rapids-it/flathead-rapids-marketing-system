'use client';

import { useCallback, useEffect, useState } from 'react';
import VariantThumb from '../VariantThumb';
import Wait from '../Wait';
import { useQueryParam } from '../useQueryParam';
import { Alert, input, primary, secondary } from '../ui';
import { setParams } from '../../lib/deeplink';
import { CAPTION_MAX, CHANNEL_LABEL, KIND_LABEL, objErrorText, type Channel, type Item, type ItemKind, type Objective } from '../../lib/objectives';
import BulkBar from './BulkBar';
import ItemView, { StatePill } from './ItemView';
import { useObjApi, useRoles } from './useObjApi';

/** The Posts and Reels of one objective. ?item=<id> opens one; ?add=image or ?add=reel opens the add form. */
export default function ItemsTab({ objective, onChanged }: { objective: Objective; onChanged: () => void }) {
  const api = useObjApi();
  const { canWrite } = useRoles();
  const [itemId] = useQueryParam('item');
  const [add] = useQueryParam('add');
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const closed = objective.status === 'ended' || objective.status === 'archived';
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });

  const load = useCallback(async () => {
    try {
      setItems((await api.items(objective.id)).data);
      setError(null);
    } catch (e) {
      setError(objErrorText(e, 'Could not load the posts.'));
    }
  }, [api, objective.id]);
  useEffect(() => void load(), [load]);

  if (itemId) return <ItemView objective={objective} itemId={itemId} onChanged={() => { void load(); onChanged(); }} onClose={() => setParams({ item: null }, 'push')} />;
  if (add === 'image' || add === 'reel') {
    return <AddItem objective={objective} kind={add} onCancel={() => setParams({ add: null }, 'push')} onAdded={(i) => { void load(); onChanged(); setParams({ add: null, item: i.id }, 'push'); }} />;
  }

  return (
    <section aria-label="Posts" className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {canWrite && !closed && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setParams({ add: 'image' }, 'push')} className={primary}>Add post</button>
          <button type="button" onClick={() => setParams({ add: 'reel' }, 'push')} className={secondary}>Add Reel</button>
          {!!items?.length && <button type="button" aria-pressed={selecting} onClick={() => { setSelecting(!selecting); setSelected(new Set()); }} className={secondary}>{selecting ? 'Stop picking' : 'Pick posts'}</button>}
        </div>
      )}
      {error && <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} />}
      {!items && !error && <Wait active message="Loading the posts" scroll={false} />}
      {items?.length === 0 && <p className="text-sm text-neutral-600 dark:text-neutral-400">{canWrite && !closed ? 'Add your first post.' : 'No posts yet.'}</p>}
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
        {items?.map((i) => (
          <li key={i.id} className={selecting ? 'flex items-center gap-2' : undefined}>
            {selecting && <input type="checkbox" checked={selected.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Pick ${KIND_LABEL[i.kind]}: ${i.caption.slice(0, 40) || 'no caption'}`} className="size-6 shrink-0" />}
            <button type="button" onClick={() => (selecting ? toggle(i.id) : setParams({ item: i.id }, 'push'))} className="grid min-h-14 w-full grid-cols-[3.5rem_1fr] gap-3 rounded-lg border border-neutral-200 p-3 text-left dark:border-neutral-800">
              {i.assets[0] ? <VariantThumb variantId={i.assets[0].asset_variant_id} className="size-14 rounded-md" /> : <span className="grid size-14 place-items-center rounded-md bg-neutral-100 text-xl dark:bg-neutral-900" aria-hidden>{i.kind === 'reel' ? '▶' : '▢'}</span>}
              <span className="grid min-w-0 gap-1">
                <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{KIND_LABEL[i.kind]}</span><StatePill state={i.state} /></span>
                <span className="truncate text-sm">{i.caption || 'No caption yet'}</span>
                <span className="text-xs text-neutral-500">{i.channels.map((c) => CHANNEL_LABEL[c]).join(', ') || 'No channel'}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {selecting && items && (
        <>
          <div aria-hidden className="h-48" />
          <BulkBar
            objective={objective}
            items={items}
            selected={selected}
            onSelectDrafts={() => setSelected(new Set(items.filter((i) => i.state === 'draft').map((i) => i.id)))}
            onClear={() => setSelected(new Set())}
            onExit={() => { setSelecting(false); setSelected(new Set()); }}
            onChanged={() => { setSelected(new Set()); void load(); onChanged(); }}
          />
        </>
      )}
    </section>
  );
}

function AddItem({ objective, kind, onAdded, onCancel }: { objective: Objective; kind: ItemKind; onAdded: (i: Item) => void; onCancel: () => void }) {
  const api = useObjApi();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [caption, setCaption] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!channels.length) return setError('Pick Facebook, Instagram, or both.');
    setBusy(true);
    setError(null);
    try {
      onAdded(await api.createItem(objective.id, { kind, channels, caption, link_url: link.trim() || undefined }));
    } catch (err) {
      setError(objErrorText(err, 'Could not add the post.'));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label={kind === 'reel' ? 'Add a Reel' : 'Add a post'} className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <h3 className="text-lg font-semibold">{kind === 'reel' ? 'Add a Reel' : 'Add a post'}</h3>
      <fieldset className="grid gap-1 text-sm">
        <legend className="mb-1">Post to</legend>
        {(['facebook', 'instagram'] as Channel[]).map((c) => (
          <label key={c} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={channels.includes(c)} onChange={() => setChannels((l) => (l.includes(c) ? l.filter((x) => x !== c) : [...l, c]))} className="size-5" />{CHANNEL_LABEL[c]}</label>
        ))}
      </fieldset>
      <label className="grid gap-1 text-sm">Caption
        <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={3} maxLength={CAPTION_MAX} className={`${input} w-full py-2`} />
      </label>
      <label className="grid gap-1 text-sm">Link people should open (optional)
        <input type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" className={`${input} w-full`} />
      </label>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">{kind === 'reel' ? 'You attach the Reel on the next screen.' : 'You choose the photo on the next screen.'}</p>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={primary}>{busy ? 'Adding…' : 'Add'}</button>
        <button type="button" onClick={onCancel} className="min-h-11 px-3 font-medium underline">Cancel</button>
      </div>
    </form>
  );
}
