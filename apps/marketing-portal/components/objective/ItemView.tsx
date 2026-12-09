'use client';

import { useCallback, useEffect, useState } from 'react';
import CopyButton from '../CopyButton';
import CopyLink from '../CopyLink';
import IdChip from '../IdChip';
import NotFound from '../NotFound';
import VariantThumb from '../VariantThumb';
import Wait from '../Wait';
import { ReelCard } from '../CampaignReel';
import { Alert, input, primary, secondary } from '../ui';
import { isRenderId, loadErrorKind } from '../../lib/campaigns';
import { setParams } from '../../lib/deeplink';
import {
  CAPTION_MAX, CHANNEL_LABEL, ITEM_STATE_LABEL, KIND_LABEL, itemActions, objErrorText, trackedLink, type Channel, type Item, type Objective,
} from '../../lib/objectives';
import HistoryList from './HistoryList';
import ItemPostNow from './ItemPostNow';
import ItemSchedule from './ItemSchedule';
import PhotoPicker from './PhotoPicker';
import { useObjApi, useRoles } from './useObjApi';

export const stateTone = (s: Item['state']) =>
  s === 'approved' || s === 'posted' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
  : s === 'rejected' ? 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
  : s === 'pending_approval' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
  : 'bg-neutral-100 dark:bg-neutral-900';
export const StatePill = ({ state }: { state: Item['state'] }) => <span className={`rounded px-2 py-0.5 text-xs font-medium ${stateTone(state)}`}>{ITEM_STATE_LABEL[state]}</span>;

/** One Post or Reel of an objective. The address (?item=) names it, so the link can be shared. */
export default function ItemView({ objective, itemId, onChanged, onClose }: { objective: Objective; itemId: string; onChanged: () => void; onClose: () => void }) {
  const api = useObjApi();
  const { canWrite, isAdmin } = useRoles();
  const [item, setItem] = useState<Item | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<'not_found' | 'forbidden' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [caption, setCaption] = useState('');
  const [channels, setChannels] = useState<Channel[]>([]);
  const [link, setLink] = useState('');
  const [picking, setPicking] = useState(false);
  const [reelText, setReelText] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [tick, setTick] = useState(0);

  const adopt = (i: Item) => { setItem(i); setCaption(i.caption); setChannels(i.channels); setLink(i.link_url ?? ''); };
  const load = useCallback(async () => {
    try {
      adopt(await api.item(objective.id, itemId));
      setError(null);
    } catch (e) {
      setKind(loadErrorKind(e));
      setError(objErrorText(e, 'Could not load this post.'));
    }
  }, [api, objective.id, itemId]);
  useEffect(() => void load(), [load]);

  if (!item) {
    if (kind) return <NotFound what="post" id={itemId} kind={kind} backHref={`/objectives/?id=${encodeURIComponent(objective.id)}&tab=posts`} backLabel="Back to the posts" />;
    if (error) return <Wait active={false} message="" error={error} onRetry={() => { setError(null); void load(); }} scroll={false} />;
    return <p role="status" aria-busy="true" className="text-sm">Loading the post…</p>;
  }

  const actions = itemActions(item.state, isAdmin, item.objective_status);
  const editable = canWrite && actions.includes('edit');
  const refresh = () => { void load(); onChanged(); setTick((n) => n + 1); };

  async function run(fn: () => Promise<unknown>, after?: () => void) {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      after?.();
      refresh();
    } catch (e) {
      setActionError(objErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  const dirty = caption !== item.caption || link !== (item.link_url ?? '') || channels.join() !== item.channels.join();
  const toggle = (c: Channel) => setChannels((l) => (l.includes(c) ? l.filter((x) => x !== c) : [...l, c]));
  const save = () => run(() => api.updateItem(objective.id, item.id, { caption, channels, link_url: link.trim() || null }), () => setSaved(true));
  const photo = item.assets[0]?.asset_variant_id;
  const step = (a: 'submit' | 'approve' | 'withdraw' | 'revise') => run(() => api.step(objective.id, item.id, a));

  return (
    <article className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-4">
      <button type="button" onClick={onClose} className="min-h-11 self-start font-medium underline">← All posts</button>
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold">{KIND_LABEL[item.kind]}</h3>
        <StatePill state={item.state} />
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={item.id} label="Post ID" showLabel />
        <CopyLink params={{ id: objective.id, tab: 'posts', item: item.id }} label="Copy link" />
      </div>
      {item.state === 'rejected' && (
        <p role="status" className="whitespace-pre-wrap break-words rounded-md bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"><strong>Rejected.</strong> {item.rejected_reason || 'No reason was given.'}</p>
      )}
      {item.state === 'pending_approval' && !isAdmin && <p className="text-sm text-neutral-600 dark:text-neutral-400">An admin has to approve this.</p>}

      {editable ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <label className="grid gap-1 text-sm">Caption
            <textarea value={caption} onChange={(e) => { setCaption(e.target.value); setSaved(false); }} rows={4} maxLength={CAPTION_MAX} className={`${input} w-full py-2`} />
            <span className="text-xs text-neutral-500">{caption.length} / {CAPTION_MAX}</span>
          </label>
          <fieldset className="grid gap-1 text-sm">
            <legend className="mb-1">Post to</legend>
            {(['facebook', 'instagram'] as Channel[]).map((c) => (
              <label key={c} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={channels.includes(c)} onChange={() => { toggle(c); setSaved(false); }} className="size-5" />{CHANNEL_LABEL[c]}</label>
            ))}
          </fieldset>
          <label className="grid gap-1 text-sm">Link people should open (optional)
            <input type="url" inputMode="url" value={link} onChange={(e) => { setLink(e.target.value); setSaved(false); }} placeholder="https://" className={`${input} w-full`} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || !dirty} onClick={() => void save()} className={primary}>{busy ? 'Saving…' : 'Save changes'}</button>
            {saved && !dirty && <span role="status" className="text-sm text-green-800 dark:text-green-300">Saved</span>}
          </div>
        </div>
      ) : (
        <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-sm">
          <dt className="text-neutral-500">Post to</dt><dd>{item.channels.map((c) => CHANNEL_LABEL[c]).join(' and ') || 'Not chosen'}</dd>
          <dt className="text-neutral-500">Caption</dt><dd className="whitespace-pre-wrap break-words">{item.caption || '—'}</dd>
          <dt className="text-neutral-500">Link</dt><dd className="break-all">{item.link_url ?? '—'}</dd>
        </dl>
      )}

      {item.kind === 'image' ? (
        <section aria-label="Photo" className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <h4 className="font-semibold">Photo</h4>
          {photo ? <VariantThumb variantId={photo} className="aspect-square w-full max-w-xs rounded-md" /> : <p className="text-sm text-neutral-500">No photo yet.</p>}
          {editable && !picking && (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => setPicking(true)} className={secondary}>{photo ? 'Change photo' : 'Choose a photo'}</button>
              {photo && <button type="button" disabled={busy} onClick={() => void run(() => api.removePhoto(objective.id, item.id, photo))} className="min-h-11 px-3 font-medium underline">Remove photo</button>}
            </div>
          )}
          {editable && picking && (
            <PhotoPicker channels={item.channels} onCancel={() => setPicking(false)}
              onPick={(v) => void run(async () => { if (photo && photo !== v) await api.removePhoto(objective.id, item.id, photo); await api.addPhoto(objective.id, item.id, v); }, () => setPicking(false))} />
          )}
        </section>
      ) : (
        <section aria-label="Reel" className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <h4 className="font-semibold">Reel</h4>
          {item.reel ? <ReelCard renderId={item.reel.render_id} targets={item.channels} reel={null} /> : <p className="text-sm text-neutral-500">No Reel attached yet.</p>}
          {editable && (
            <div className="grid gap-2 text-sm">
              <a href={`/reels/new/?objective=${encodeURIComponent(objective.id)}&item=${encodeURIComponent(item.id)}`} className="inline-flex min-h-11 items-center self-start font-medium text-brand underline dark:text-sky-400">Make a new Reel</a>
              <label className="grid gap-1">Or paste a Reel id from the Reel library
                <input value={reelText} onChange={(e) => setReelText(e.target.value)} className={`${input} max-w-sm`} spellCheck={false} autoComplete="off" />
              </label>
              <button type="button" disabled={busy || !isRenderId(reelText)} onClick={() => void run(() => api.setReel(objective.id, item.id, reelText.trim().toLowerCase()), () => setReelText(''))} className={`${secondary} self-start`}>Attach this Reel</button>
            </div>
          )}
        </section>
      )}

      {item.link_url && item.channels.length > 0 && (
        <section aria-label="Tracked links" className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <h4 className="font-semibold">Tracked links</h4>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">Use this link for the signup page. It carries tags so signups can be tied to this post.</p>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
            {item.channels.map((c) => {
              const url = trackedLink(item.link_url, objective, item.id, c);
              return url ? (
                <li key={c} className="grid gap-1 text-sm"><span className="font-medium">{CHANNEL_LABEL[c]}</span><span className="break-all text-neutral-600 dark:text-neutral-400">{url}</span><CopyButton text={url} label="Copy link" what={`${CHANNEL_LABEL[c]} tracked link`} /></li>
              ) : null;
            })}
          </ul>
        </section>
      )}

      {actionError && <Alert>{actionError}</Alert>}
      <div className="flex flex-wrap gap-2">
        {canWrite && actions.includes('submit') && <button type="button" disabled={busy} onClick={() => void step('submit')} className={primary}>Send for approval</button>}
        {isAdmin && actions.includes('approve') && <button type="button" disabled={busy} onClick={() => void step('approve')} className={primary}>Approve</button>}
        {isAdmin && actions.includes('reject') && !rejecting && <button type="button" disabled={busy} onClick={() => setRejecting(true)} className={secondary}>Reject…</button>}
        {canWrite && actions.includes('withdraw') && <button type="button" disabled={busy} onClick={() => void step('withdraw')} className={secondary}>Withdraw</button>}
        {canWrite && actions.includes('revise') && <button type="button" disabled={busy} onClick={() => void step('revise')} className={secondary}>{item.state === 'approved' ? 'Edit (needs new approval)' : 'Back to draft'}</button>}
        {canWrite && actions.includes('delete') && !deleting && <button type="button" disabled={busy} onClick={() => setDeleting(true)} className={secondary}>Delete…</button>}
      </div>
      {rejecting && (
        <form onSubmit={(e) => { e.preventDefault(); void run(() => api.step(objective.id, item.id, 'reject', { reason: reason.trim() }), () => { setRejecting(false); setReason(''); }); }} className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <label className="grid gap-1 text-sm">Why is it rejected?<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className={`${input} w-full py-2`} required autoFocus /></label>
          <div className="flex gap-2"><button type="submit" disabled={busy || !reason.trim()} className={secondary}>Reject post</button><button type="button" onClick={() => setRejecting(false)} className="min-h-11 px-3 font-medium underline">Cancel</button></div>
        </form>
      )}
      {deleting && (
        <div role="alertdialog" aria-label="Delete this draft" className="grid gap-2 rounded-md border border-red-300 p-3 text-sm dark:border-red-800">
          <p>Delete this draft? This cannot be undone.</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void run(() => api.deleteItem(objective.id, item.id), onClose)} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">Yes, delete it</button>
            <button type="button" onClick={() => setDeleting(false)} className="min-h-11 px-3 font-medium underline">Keep it</button>
          </div>
        </div>
      )}

      {canWrite && actions.includes('schedule') && <ItemSchedule item={item} onChanged={refresh} />}
      {canWrite && actions.includes('post') && <ItemPostNow item={item} onDone={refresh} />}
      <HistoryList id={objective.id} itemId={item.id} refresh={`${item.state}-${tick}`} />
    </article>
  );
}

export const openItem = (id: string | null) => setParams({ item: id }, id ? 'push' : 'replace');
