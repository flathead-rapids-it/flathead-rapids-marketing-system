'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import ActionBar from '../ActionBar';
import CopyButton from '../CopyButton';
import CopyLink from '../CopyLink';
import IdChip from '../IdChip';
import NotFound from '../NotFound';
import VariantThumb from '../VariantThumb';
import Wait from '../Wait';
import { Alert, BusyButton, input, primary, secondary } from '../ui';
import { useReveal } from '../useReveal';
import { POST_POLL_MS } from '../../lib/campaigns';
import { revealSection, REVEAL_MARGIN } from '../../lib/scroll';
import { EDIT_APPROVED_LINE, POSTING_LOCKED, TONE_CLASS, canEditApproved, leftOf, leftChecklist, postLinkParams, postStage, primaryOf, type Target } from '../../lib/post-screen';
import { loadErrorKind } from '../../lib/campaigns';
import { setParams } from '../../lib/deeplink';
import { publishReason, UNDO_MS } from '../../lib/reel-attach';
import type { ScheduleRow } from '../../lib/schedule';
import { useQueryParam } from '../useQueryParam';
import { clearBackup, createAutosaver, isDirty, isStale, patchOf, readBackup, restorable, writeBackup, type Autosaver, type Backup, type Fields, type SaveState } from '../../lib/autosave';
import { subscribeNetwork } from '../../lib/network';
import {
  CAPTION_MAX, CHANNEL_LABEL, FACEBOOK_FIRST_NOTE, ITEM_STATE_LABEL, KIND_LABEL, itemActions, objErrorText, toggleChannel, trackedLink, type Channel, type Item, type Objective,
} from '../../lib/objectives';
import Thread from './Thread';
import ItemPostNow from './ItemPostNow';
import ItemSchedule, { toRows } from './ItemSchedule';
import PhotoPicker from './PhotoPicker';
import ReelAttach from './ReelAttach';
import SaveChip from './SaveChip';
import { useObjApi, useRoles } from './useObjApi';

/** The API sends updated_at with every post; the shared Item type does not list it. */
type Versioned = Item & { updated_at?: string };
const serverFields = (i: Item): Fields => ({ caption: i.caption, channels: i.channels, link: i.link_url ?? '' });
const when = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Denver' }) : 'a moment ago');

export const stateTone = (s: Item['state']) =>
  s === 'approved' || s === 'posted' ? 'bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100'
  : s === 'rejected' ? 'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
  : s === 'pending_approval' ? 'bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
  : 'bg-neutral-100 dark:bg-neutral-900';
export const StatePill = ({ state }: { state: Item['state'] }) => <span className={`rounded px-2 py-0.5 text-xs font-medium ${stateTone(state)}`}>{ITEM_STATE_LABEL[state]}</span>;

/** Grey bars in the shape of the post screen while it loads. Shown after 300 ms so a fast load never flashes. */
export function ItemSkeleton() {
  const [show, setShow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setShow(true), 300); return () => clearTimeout(t); }, []);
  const bar = 'rounded bg-neutral-200 motion-safe:animate-pulse dark:bg-neutral-800';
  return (
    <div role="status" aria-busy="true" aria-label="Loading the post" data-skeleton className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <span className="sr-only">Loading the post…</span>
      {show && (
        <div aria-hidden className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="grid gap-3"><div className={`${bar} h-7 w-2/3`} /><div className={`${bar} h-4 w-full`} /><div className={`${bar} aspect-square w-full max-w-xs`} /></div>
          <div className="grid gap-3"><div className={`${bar} h-24 w-full`} /><div className={`${bar} h-11 w-full`} /><div className={`${bar} h-11 w-full`} /></div>
        </div>
      )}
    </div>
  );
}

/** One Post or Reel of an objective. The address (?item=) names it, so the link can be shared. */
export default function ItemView({ objective, itemId, onChanged, onClose }: { objective: Objective; itemId: string; onChanged: () => void; onClose: () => void }) {
  const api = useObjApi();
  const { canWrite, isAdmin } = useRoles();
  const [item, setItem] = useState<Item | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<'not_found' | 'forbidden' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Which button is working, so only that one shows the spinner.
  const [doing, setDoing] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [channels, setChannels] = useState<Channel[]>([]);
  const [link, setLink] = useState('');
  // ?pick=photo opens the photo picker (Back closes it). ?pick=reel is the Reel picker, owned by ReelAttach.
  const [pickParam, setPickParam] = useQueryParam('pick');
  const picking = pickParam === 'photo';
  const setPicking = (open: boolean) => setPickParam(open ? 'photo' : null, open ? 'push' : 'replace');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [tick, setTick] = useState(0);
  // The post's schedule rows, to tell scheduled, posting and failed apart. Null: not read (the post's own state decides).
  // ItemView is the only owner: Schedule and Post now get them as props, and this is the only poller.
  const [rows, setRows] = useState<ScheduleRow[] | null>(null);
  // Remove photo gives an 8 second Undo that puts the photo back.
  const [photoUndo, setPhotoUndo] = useState<{ variant: string; at: number } | null>(null);
  const photoNoteRef = useRef<HTMLDivElement>(null);
  const photoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(photoTimer.current), []);
  useReveal(photoNoteRef, photoUndo?.at);
  // Counts the steps (send, approve...) that finished, so the header scrolls into view after each one.
  const [stepTick, setStepTick] = useState(0);
  const headRef = useRef<HTMLElement>(null);
  const mediaRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLTextAreaElement>(null);
  const channelsRef = useRef<HTMLFieldSetElement>(null);
  const publishRef = useRef<HTMLDivElement>(null);
  const rejectRef = useRef<HTMLFormElement>(null);
  const deleteRef = useRef<HTMLDivElement>(null);
  useReveal(headRef, stepTick, { focus: false, block: 'start' });
  useReveal(rejectRef, rejecting);
  useReveal(deleteRef, deleting);
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'idle' });
  const [theirs, setTheirs] = useState<Versioned | null>(null);
  const [offer, setOffer] = useState<Backup | null>(null);
  // Latest values for the autosaver, which outlives a render.
  const itemRef = useRef<Versioned | null>(null);
  const fieldsRef = useRef<Fields>({ caption: '', channels: [], link: '' });
  fieldsRef.current = { caption, channels, link };
  const runRef = useRef<() => Promise<void>>(async () => undefined);
  const saverRef = useRef<Autosaver | null>(null);
  saverRef.current ??= createAutosaver({ run: () => runRef.current(), onState: setSaveState });
  const saver = saverRef.current;
  const autoFlush = () => { if (itemRef.current?.state === 'draft') void saver.flush(); };

  const adopt = (i: Item) => { itemRef.current = i; setItem(i); setCaption(i.caption); setChannels(i.channels); setLink(i.link_url ?? ''); };
  const load = useCallback(async () => {
    try {
      const i = await api.item(objective.id, itemId) as Versioned;
      adopt(i);
      setOffer(restorable(readBackup(localStorage, i.id), serverFields(i), i.updated_at));
      setError(null);
    } catch (e) {
      setKind(loadErrorKind(e));
      setError(objErrorText(e, 'Could not load this post.'));
    }
  }, [api, objective.id, itemId]);
  useEffect(() => void load(), [load]);

  const itemState = item?.state;
  const loadRows = useCallback(async () => {
    if (itemState !== 'approved' && itemState !== 'posted') return setRows(null);
    try { setRows(toRows((await api.schedule(objective.id, itemId)).data)); } catch { setRows(null); }
  }, [api, objective.id, itemId, itemState]);
  useEffect(() => void loadRows(), [loadRows, tick]);
  // A Reel stays "firing" while Meta makes the video: ask again until it settles, then read the post.
  const firing = !!rows?.some((r) => r.state === 'firing');
  const wasFiring = useRef(false);
  useEffect(() => {
    if (!firing) return;
    const t = setInterval(() => void loadRows(), POST_POLL_MS);
    return () => clearInterval(t);
  }, [firing, loadRows]);
  useEffect(() => {
    if (wasFiring.current && !firing) { void load(); onChanged(); }
    wasFiring.current = firing;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firing]);

  runRef.current = async () => {
    const it = itemRef.current;
    const f = fieldsRef.current;
    if (!it || !isDirty(f, serverFields(it))) return;
    try {
      const saved = (await api.updateItem(objective.id, it.id, { ...patchOf(f), ...(it.updated_at ? { expected_updated_at: it.updated_at } : {}) })) as Versioned;
      itemRef.current = saved;
      setItem(saved);
      onChanged();
    } catch (e) {
      if (isStale(e)) setTheirs((await api.item(objective.id, it.id).catch(() => null)) as Versioned | null);
      throw e;
    }
  };

  // A new post: forget the old one's state, and save what the old one had on the way out.
  useEffect(() => {
    saver.unblock();
    setSaveState({ kind: 'idle' });
    setTheirs(null);
    setOffer(null);
    return () => autoFlush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);
  // Unsaved text: keep a copy on this device, and save it 1.5 s after the last key (drafts only).
  useEffect(() => {
    const it = itemRef.current;
    if (!it || offer) return;
    if (isDirty({ caption, channels, link }, serverFields(it))) {
      writeBackup(localStorage, it.id, { caption, channels, link });
      if (it.state === 'draft') saver.touch();
    } else clearBackup(localStorage, it.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caption, channels, link, item, offer]);
  // Back online, or the tab is hidden: save now.
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') autoFlush(); };
    document.addEventListener('visibilitychange', hide);
    const off = subscribeNetwork(autoFlush);
    return () => { document.removeEventListener('visibilitychange', hide); off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!item) {
    if (kind) return <NotFound what="post" id={itemId} kind={kind} backHref={`/objectives/?id=${encodeURIComponent(objective.id)}&tab=posts`} backLabel="Back to the posts" />;
    if (error) return <Wait active={false} message="" error={error} onRetry={() => { setError(null); void load(); }} scroll={false} />;
    return <ItemSkeleton />;
  }

  const actions = itemActions(item.state, isAdmin, item.objective_status);
  const editable = canWrite && actions.includes('edit');
  const refresh = () => { void load(); onChanged(); setTick((n) => n + 1); };

  async function run(fn: () => Promise<unknown>, after?: () => void, key: string | null = null) {
    setBusy(true);
    setDoing(key);
    setActionError(null);
    try {
      await fn();
      after?.();
      refresh();
    } catch (e) {
      setActionError(objErrorText(e));
    } finally {
      setBusy(false);
      setDoing(null);
    }
  }

  const offerPhotoUndo = (variant: string) => {
    clearTimeout(photoTimer.current);
    setPhotoUndo({ variant, at: Date.now() });
    photoTimer.current = setTimeout(() => setPhotoUndo(null), UNDO_MS);
  };

  const who = { isAdmin, canWrite };
  const stage = postStage(item, rows, who);
  const primaryAct = primaryOf(item, stage, who);
  const left = leftOf(item);
  const publishWhy = publishReason(item, actions);
  // A post that is going out cannot be scheduled or posted again.
  const publishNote = stage.locked ? POSTING_LOCKED : publishWhy;
  const showBar = !!(actionError || primaryAct || (canWrite && actions.includes('withdraw')) || (isAdmin && canWrite && actions.includes('reject') && !rejecting));
  const go = (t: Target) => revealSection({ media: mediaRef, caption: captionRef, channels: channelsRef, publish: publishRef }[t].current, { block: t === 'publish' ? 'start' : 'nearest' });
  // A Reel change moves the post's version, so unsaved text is saved first; if it cannot be saved, the Reel does not change.
  const prepareReel = async () => {
    if (editable && isDirty(fieldsRef.current, serverFields(itemRef.current ?? item))) await saver.flush();
    if (editable && itemRef.current && isDirty(fieldsRef.current, serverFields(itemRef.current))) throw new Error('Your changes are not saved yet. Save them first.');
  };
  // After "someone else changed this post": read it again. Text typed here stays on this device (the backup offer).
  const reloadAll = async () => { setTheirs(null); await load(); };
  const dirty = isDirty({ caption, channels, link }, serverFields(item));
  const saving = saveState.kind === 'saving';
  const toggle = (c: Channel) => setChannels((l) => toggleChannel(l, c));
  const photo = item.assets[0]?.asset_variant_id;
  // A step (send, approve...) works on the saved copy, so unsaved text is saved first, and a failed save stops the step.
  const step = (a: 'submit' | 'approve' | 'withdraw' | 'revise' | 'remove') => run(async () => {
    if (editable && isDirty(fieldsRef.current, serverFields(itemRef.current ?? item))) await saver.flush();
    if (editable && itemRef.current && isDirty(fieldsRef.current, serverFields(itemRef.current))) throw new Error('Your changes are not saved yet. Save them first.');
    return api.step(objective.id, item.id, a);
  }, () => setStepTick((n) => n + 1), a);
  // The three ways out of a conflict. The person's own text is only replaced when they pick "theirs".
  const useTheirs = () => { if (theirs) { adopt(theirs); clearBackup(localStorage, theirs.id); } else void load(); setTheirs(null); saver.unblock(); setSaveState({ kind: 'idle' }); };
  const keepMine = () => { if (theirs) { itemRef.current = theirs; setItem(theirs); } setTheirs(null); saver.unblock(); void saver.flush(); };
  const copyMine = () => { void navigator.clipboard?.writeText(caption).catch(() => undefined); useTheirs(); };

  return (
    <article className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <button type="button" onClick={onClose} className="min-h-11 justify-self-start self-start font-medium underline max-md:hidden">← All posts</button>
      <header ref={headRef} aria-label="Post status" className={`grid grid-cols-[minmax(0,1fr)] gap-2 ${REVEAL_MARGIN}`}>
        <div className="flex flex-wrap items-center gap-2">
          {/* Phone: Back shares the title row, so the post starts higher. Desktop keeps its own row above. */}
          <button type="button" onClick={onClose} className="-ml-1 inline-flex min-h-11 items-center px-1 font-medium underline md:hidden">← All posts</button>
          <h3 className="text-lg font-semibold">{KIND_LABEL[item.kind]}</h3>
          <span data-stage={stage.key} className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium ${TONE_CLASS[stage.tone]}`}>
            {stage.label}
          </span>
          {!canWrite && <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium dark:bg-neutral-800">View only</span>}
        </div>
        <p role="status" className="text-sm text-neutral-700 dark:text-neutral-300">{stage.next}</p>
        <div className="flex flex-wrap items-center gap-2">
          <IdChip id={item.id} label="Post ID" showLabel />
          <CopyLink params={postLinkParams(objective.id, item.id)} label="Copy link" />
          {canWrite && (actions.includes('delete') || actions.includes('remove')) && (
            <details className="relative">
              <summary className={`${secondary} inline-flex cursor-pointer items-center`}>More</summary>
              <div className="absolute left-0 z-10 mt-1 grid min-w-48 gap-2 rounded-md border border-neutral-200 bg-white p-2 dark:border-neutral-800 dark:bg-neutral-950">
                {actions.includes('delete') && !deleting && <button type="button" disabled={busy} onClick={() => setDeleting(true)} className={secondary}>Delete…</button>}
                {actions.includes('remove') && <BusyButton variant="secondary" busy={doing === 'remove'} busyLabel="Removing…" disabled={busy} onClick={() => void step('remove')} title="Only works after the live post was deleted">Remove from this objective</BusyButton>}
              </div>
            </details>
          )}
        </div>
      </header>
      {item.state === 'rejected' && (
        <p role="status" className="whitespace-pre-wrap break-words rounded-md bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"><strong>Rejected.</strong> {item.rejected_reason || 'No reason was given.'}</p>
      )}
      {left.length > 0 && item.state !== 'posted' && item.state !== 'removed' && (
        <section aria-label="What is left" className="grid grid-cols-[minmax(0,1fr)] gap-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          <h4 className="font-semibold">What is left</h4>
          <ul className="grid gap-1">
            {leftChecklist(item).map((r) => (
              <li key={r.key} className="flex items-start gap-2">
                <span aria-hidden className="mt-3 shrink-0">{r.ok ? '✓' : '○'}</span>
                {r.ok ? <span className="min-h-11 py-2 text-neutral-600 dark:text-neutral-400"><span className="sr-only">Done: </span>{r.label}</span>
                  : editable ? <button type="button" onClick={() => go(r.target)} className="min-h-11 py-2 text-left font-medium underline">{r.reason}</button>
                  : <span className="min-h-11 py-2">{r.reason}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {rejecting && (
        <form ref={rejectRef} onSubmit={(e) => { e.preventDefault(); void run(() => api.step(objective.id, item.id, 'reject', { reason: reason.trim() }), () => { setRejecting(false); setReason(''); setStepTick((n) => n + 1); }, 'reject'); }} className={`grid grid-cols-[minmax(0,1fr)] gap-2 ${REVEAL_MARGIN}`}>
          <label className="grid gap-1 text-sm">Why is it rejected?<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className={`${input} w-full py-2`} required autoFocus /></label>
          <div className="flex gap-2"><BusyButton type="submit" variant="secondary" busy={doing === 'reject'} busyLabel="Rejecting…" disabled={busy || !reason.trim()}>Reject post</BusyButton><button type="button" onClick={() => setRejecting(false)} className="min-h-11 px-3 font-medium underline">Cancel</button></div>
        </form>
      )}
      {deleting && (
        <div ref={deleteRef} role="alertdialog" aria-label="Delete this draft" className={`grid gap-2 rounded-md border border-red-300 p-3 text-sm dark:border-red-800 ${REVEAL_MARGIN}`}>
          <p>Delete this draft? This cannot be undone.</p>
          <div className="flex gap-2">
            <BusyButton variant="danger" busy={doing === 'delete'} busyLabel="Deleting…" disabled={busy} onClick={() => void run(() => api.deleteItem(objective.id, item.id), onClose, 'delete')}>Yes, delete it</BusyButton>
            <button type="button" onClick={() => setDeleting(false)} className="min-h-11 px-3 font-medium underline">Keep it</button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
        <div ref={mediaRef} className={`${REVEAL_MARGIN} max-lg:order-2`}>
          {item.kind === 'image' ? (
            <section aria-label="Photo" className="grid grid-cols-[minmax(0,1fr)] gap-2">
              <h4 className="font-semibold">Photo</h4>
              {photo ? <VariantThumb variantId={photo} className="aspect-square w-full max-w-xs rounded-md" /> : <p className="text-sm text-neutral-500">No photo yet.</p>}
              {editable && !picking && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => setPicking(true)} className={secondary}>{photo ? 'Change photo' : 'Choose a photo'}</button>
                  {photo && <BusyButton variant="secondary" busy={doing === 'photo'} busyLabel="Removing…" disabled={busy} onClick={() => void run(() => api.removePhoto(objective.id, item.id, photo), () => offerPhotoUndo(photo), 'photo')}>Remove photo</BusyButton>}
                </div>
              )}
              <div ref={photoNoteRef} aria-live="polite" className={`grid gap-2 text-sm empty:hidden ${REVEAL_MARGIN}`}>
                {photoUndo && (
                  <p role="status" className="flex flex-wrap items-center gap-2">Photo removed.
                    <BusyButton variant="secondary" busy={doing === 'photoundo'} busyLabel="Undoing…" disabled={busy} onClick={() => void run(() => api.addPhoto(objective.id, item.id, photoUndo.variant), () => { clearTimeout(photoTimer.current); setPhotoUndo(null); }, 'photoundo')}>Undo</BusyButton>
                  </p>
                )}
              </div>
              {editable && picking && (
                <PhotoPicker channels={item.channels} onCancel={() => setPicking(false)}
                  onPick={(v) => void run(async () => { if (photo && photo !== v) await api.removePhoto(objective.id, item.id, photo); await api.addPhoto(objective.id, item.id, v); }, () => setPicking(false))} />
              )}
            </section>
          ) : (
            <ReelAttach key={item.id} objectiveId={objective.id} item={item} canWrite={canWrite} isAdmin={isAdmin} editable={editable}
              prepare={prepareReel} version={() => itemRef.current?.updated_at} onChanged={() => { void load(); onChanged(); }} onReload={reloadAll} />
          )}
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 max-lg:order-1">
          {editable ? (
            <div onBlur={autoFlush} className="grid grid-cols-[minmax(0,1fr)] gap-3">
              {offer && (
                <div role="alert" className="grid gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
                  <p><strong>Unsaved text found.</strong> You typed this on this device at {when(offer.at)} and it was never saved.</p>
                  <p className="whitespace-pre-wrap break-words">{offer.caption || '(empty caption)'}</p>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => { setCaption(offer.caption); setChannels(offer.channels as Channel[]); setLink(offer.link); setOffer(null); }} className={primary}>Restore your unsaved text</button>
                    <button type="button" onClick={() => { clearBackup(localStorage, item.id); setOffer(null); }} className="min-h-11 px-3 font-medium underline">Discard it</button>
                  </div>
                </div>
              )}
              {saveState.kind === 'stale' && (
                <div role="alert" className="grid gap-2 rounded-md border border-red-300 p-3 text-sm dark:border-red-800">
                  <p><strong>Someone else changed this post at {when(theirs?.updated_at)}.</strong> Your text is still here and is not saved. Nothing was overwritten.</p>
                  {theirs && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="grid gap-1"><span className="font-medium">Yours</span><span className="whitespace-pre-wrap break-words rounded bg-neutral-100 p-2 dark:bg-neutral-900">{caption || '—'}</span></div>
                      <div className="grid gap-1"><span className="font-medium">Theirs</span><span className="whitespace-pre-wrap break-words rounded bg-neutral-100 p-2 dark:bg-neutral-900">{theirs.caption || '—'}</span></div>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {theirs && <button type="button" onClick={keepMine} className={primary}>Keep mine</button>}
                    {theirs && <button type="button" onClick={useTheirs} className={secondary}>Use theirs</button>}
                    <button type="button" onClick={copyMine} className={secondary}>Copy mine and reload</button>
                  </div>
                </div>
              )}
              <label className={`grid gap-1 text-sm ${REVEAL_MARGIN}`}>Caption
                <textarea ref={captionRef} value={caption} onChange={(e) => setCaption(e.target.value)} rows={4} maxLength={CAPTION_MAX} className={`${input} w-full py-2`} />
                <span className="text-xs text-neutral-500">{caption.length} / {CAPTION_MAX}</span>
              </label>
              <fieldset ref={channelsRef} className={`grid gap-1 text-sm ${REVEAL_MARGIN}`}>
                <legend className="mb-1">Post to</legend>
                {(['facebook', 'instagram'] as Channel[]).map((c) => (
                  <label key={c} className="flex min-h-11 items-center gap-2 rounded-md border border-neutral-300 px-3 dark:border-neutral-700"><input type="checkbox" checked={channels.includes(c)} disabled={c === 'facebook' && channels.includes('facebook') && channels.includes('instagram')} onChange={() => toggle(c)} className="size-6 shrink-0" />{CHANNEL_LABEL[c]}</label>
                ))}
                <p className="text-xs text-neutral-500">{FACEBOOK_FIRST_NOTE}</p>
              </fieldset>
              <label className="grid gap-1 text-sm">Link people should open (optional)
                <input type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" className={`${input} w-full`} />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <BusyButton busy={saving} busyLabel="Saving…" disabled={busy || !dirty || saveState.kind === 'stale'} onClick={() => void saver.flush()}>Save changes</BusyButton>
                <SaveChip state={saveState} />
              </div>
            </div>
          ) : (
            <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-sm">
              <dt className="text-neutral-500">Post to</dt><dd>{item.channels.map((c) => CHANNEL_LABEL[c]).join(' and ') || 'Not chosen'}</dd>
              <dt className="text-neutral-500">Caption</dt><dd className="whitespace-pre-wrap break-words">{item.caption || '—'}</dd>
              <dt className="text-neutral-500">Link</dt><dd className="break-all">{item.link_url ?? '—'}</dd>
            </dl>
          )}
          {canEditApproved(stage, actions, canWrite) && (
            <div className="grid gap-2 rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
              <p>{EDIT_APPROVED_LINE}</p>
              <div><BusyButton variant="secondary" busy={doing === 'revise'} busyLabel="Working…" disabled={busy} onClick={() => void step('revise')}>Edit (back to draft)</BusyButton></div>
            </div>
          )}
        </div>
      </div>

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

      {canWrite && item.state !== 'removed' && (
        <div ref={publishRef} className={`grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2 lg:items-start ${REVEAL_MARGIN}`}>
          <ItemSchedule item={item} rows={rows ?? []} onRows={setRows} reload={loadRows} onChanged={refresh} disabledReason={publishNote} />
          <ItemPostNow item={item} rows={rows ?? []} onRows={setRows} onDone={refresh} disabledReason={publishNote} />
        </div>
      )}
      <Thread id={objective.id} itemId={item.id} refresh={`${item.state}-${tick}`} />

      {showBar && (
        <ActionBar
          middle={canWrite && actions.includes('withdraw') ? <BusyButton variant="secondary" busy={doing === 'withdraw'} busyLabel="Working…" disabled={busy} onClick={() => void step('withdraw')}>Withdraw</BusyButton> : undefined}
          back={isAdmin && canWrite && actions.includes('reject') && !rejecting ? { label: 'Reject…', onClick: () => setRejecting(true), disabled: busy } : undefined}
          primary={primaryAct ? {
            label: primaryAct.label,
            onClick: () => (primaryAct.kind === 'go' ? go(primaryAct.target) : void step(primaryAct.step)),
            busy: primaryAct.kind === 'step' && doing === primaryAct.step,
            busyLabel: primaryAct.kind === 'step' ? primaryAct.busyLabel : undefined,
            disabled: primaryAct.kind === 'step' && (busy || !!primaryAct.disabled),
            reason: primaryAct.kind === 'step' ? primaryAct.reason : null,
          } : undefined}
        >
          {actionError && <Alert>{actionError}</Alert>}
        </ActionBar>
      )}
    </article>
  );
}

export const openItem = (id: string | null) => setParams({ item: id }, id ? 'push' : 'replace');
