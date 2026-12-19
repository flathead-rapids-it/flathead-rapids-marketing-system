'use client';

import { useEffect, useRef, useState } from 'react';
import { clearBackup, readBackup, writeBackup, type Backup } from '../../lib/autosave';
import LoadingImage from '../LoadingImage';
import VariantThumb from '../VariantThumb';
import ReelPicker from '../reel/ReelPicker';
import PhotoPicker from './PhotoPicker';
import { useQueryParam } from '../useQueryParam';
import { useReveal } from '../useReveal';
import { Alert, BusyButton, input, secondary } from '../ui';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { CAPTION_MAX, CHANNEL_LABEL, FACEBOOK_FIRST_NOTE, KIND_LABEL, objErrorText, toggleChannel, type Channel, type ItemKind, type Objective } from '../../lib/objectives';
import type { ReelRenderSummary } from '../../lib/api';
import { reelTitle } from '../../lib/reel-library';
import { usedInLabel } from '../../lib/reel-picker';
import { reelLength } from '../../lib/reels';
import { MAKE_REEL_HREF, addBackupId, addPost, isPickingMedia, pickValueOf, needsLine, type AddMedia, type AddResult } from '../../lib/objectiveItems';
import { useObjApi } from './useObjApi';

type Chosen = { media: Exclude<AddMedia, null>; reel?: ReelRenderSummary };

/**
 * Add a post on one page: choose the media first (a Reel from the picker, or a photo), then channels, caption and link,
 * with a live preview. "Skip media for now" makes a draft that says what it needs.
 * The address holds ?add=, ?skip=1 (media skipped) and ?pick= (the picker is open again to change the media).
 */
export default function AddItem({ objective, kind, onAdded, onCancel }: { objective: Objective; kind: ItemKind; onAdded: (r: AddResult) => void; onCancel: () => void }) {
  const api = useObjApi();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [caption, setCaption] = useState('');
  const [link, setLink] = useState('');
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skip, setSkip] = useQueryParam('skip');
  const [pick, setPick] = useQueryParam('pick');
  const skipped = skip === '1' && !chosen;
  const changing = isPickingMedia(pick, kind);
  const [offer, setOffer] = useState<Backup | null>(null);
  // Typed text is kept on this device when the form closes without adding (Cancel, another tab, Back). Same backup as the post screen.
  const live = useRef({ caption, link, channels, added: false });
  live.current = { caption, link, channels, added: live.current.added };
  const backupId = addBackupId(objective.id);
  useEffect(() => {
    setOffer(readBackup(localStorage, backupId));
    return () => {
      const l = live.current;
      if (!l.added && (l.caption.trim() || l.link.trim())) writeBackup(localStorage, backupId, { caption: l.caption, channels: l.channels, link: l.link });
    };
  }, [backupId]);
  const picking = chosen ? changing : !skipped;
  const [shown, setShown] = useState(0);
  const formRef = useRef<HTMLDivElement>(null);
  const errRef = useRef<HTMLDivElement>(null);
  const [errAt, setErrAt] = useState(0);
  useReveal(formRef, shown);
  useReveal(errRef, errAt);

  const hasMedia = !!chosen;
  const needs = needsLine({ kind, caption, channels, hasMedia });
  const noun = kind === 'reel' ? 'Reel' : 'photo';

  const choose = (c: Chosen) => {
    setChosen(c);
    setPick(null);
    setSkip(null);
    setShown((n) => n + 1);
  };
  const skipMedia = () => {
    setSkip('1');
    setShown((n) => n + 1);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!channels.length) {
      setError('Pick Facebook, Instagram, or both.');
      setErrAt((n) => n + 1);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const media: AddMedia = chosen ? (chosen.media) : null;
      const r = await addPost(api, objective.id, { kind, channels, caption, link, media });
      live.current.added = true;
      clearBackup(localStorage, backupId);
      onAdded(r);
    } catch (err) {
      setError(objErrorText(err, 'Could not add the post.'));
      setErrAt((n) => n + 1);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label={kind === 'reel' ? 'Add a Reel' : 'Add a post'} className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">{kind === 'reel' ? 'Add a Reel' : 'Add a post'}</h3>
        <button type="button" onClick={onCancel} disabled={busy} className={secondary}>Cancel</button>
      </header>

      {picking && (
        <section aria-label={`Choose a ${noun}`} className="grid grid-cols-[minmax(0,1fr)] gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">1. Choose a {noun}</p>
            {chosen ? (
              <button type="button" onClick={() => setPick(null)} className={secondary}>Keep the {noun} I have</button>
            ) : (
              <button type="button" onClick={skipMedia} className={secondary}>Skip {noun} for now</button>
            )}
          </div>
          {kind === 'reel' ? (
            <ReelPicker
              value={chosen?.media.type === 'reel' ? chosen.media.renderId : null}
              makeHref={MAKE_REEL_HREF}
              useLabel="Use this Reel"
              busyLabel="Choosing…"
              warn={(r) => (r.used_in && r.used_in > 0 ? `${usedInLabel(r.used_in)}. It can be used again.` : null)}
              onUse={(r) => choose({ media: { type: 'reel', renderId: r.id }, reel: r })}
            />
          ) : (
            <PhotoPicker
              channels={channels}
              onPick={(variantId) => choose({ media: { type: 'photo', variantId } })}
              onCancel={() => (chosen ? setPick(null) : skipMedia())}
            />
          )}
        </section>
      )}

      {!picking && (
        <div ref={formRef} tabIndex={-1} className={`grid grid-cols-[minmax(0,1fr)] gap-4 outline-none lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] ${REVEAL_MARGIN}`}>
          <div className="grid content-start gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">2. Say what to post</p>
              <button type="button" onClick={() => setPick(pickValueOf(kind))} disabled={busy} className={secondary}>{chosen ? `Change ${noun}` : `Choose a ${noun}`}</button>
            </div>
            <fieldset className="grid gap-1 text-sm">
              <legend className="mb-1">Post to</legend>
              {(['facebook', 'instagram'] as Channel[]).map((c) => (
                <label key={c} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={channels.includes(c)} onChange={() => setChannels((l) => toggleChannel(l, c))} className="size-6" />{CHANNEL_LABEL[c]}</label>
              ))}
              <p className="text-xs text-neutral-600 dark:text-neutral-400">{FACEBOOK_FIRST_NOTE}</p>
            </fieldset>
            <label className="grid gap-1 text-sm">Caption
              <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={4} maxLength={CAPTION_MAX} className={`${input} w-full py-2`} />
              <span className="text-xs text-neutral-600 dark:text-neutral-400">{caption.length} of {CAPTION_MAX}</span>
            </label>
            <label className="grid gap-1 text-sm">Link people should open (optional)
              <input type="url" inputMode="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" className={`${input} w-full`} />
            </label>
          </div>

          <aside aria-label="Preview" className="order-first grid content-start gap-2 rounded-lg border border-neutral-200 p-3 lg:order-none lg:sticky lg:top-4 dark:border-neutral-800">
            <p className="text-sm font-medium">Preview</p>
            <Preview kind={kind} chosen={chosen} />
            <p className="text-sm font-medium">{KIND_LABEL[kind]}</p>
            <p className="whitespace-pre-wrap break-words text-sm">{caption.trim() || <span className="text-neutral-500">No caption yet</span>}</p>
            {link.trim() && <p className="break-all text-xs text-neutral-600 dark:text-neutral-400">{link.trim()}</p>}
            <p className="text-xs text-neutral-600 dark:text-neutral-400">{channels.map((c) => CHANNEL_LABEL[c]).join(', ') || 'No channel yet'}</p>
            {needs && <p role="status" className="rounded-md bg-amber-50 p-2 text-sm font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100">{needs}</p>}
            <div className="grid gap-1">
              <button type="button" disabled aria-describedby="send-reason" className="min-h-11 rounded-lg border border-neutral-300 px-4 font-medium opacity-50 dark:border-neutral-700">Send for approval</button>
              <p id="send-reason" className="text-xs text-neutral-600 dark:text-neutral-400">{needs ? `Not yet. ${needs}.` : 'Add the post first. Then you can send it from the list.'}</p>
            </div>
          </aside>
        </div>
      )}

      {offer && (
        <div role="status" className="grid gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <p>Text from a post you did not add is saved on this device.</p>
          <p className="break-words italic">{offer.caption.slice(0, 120) || offer.link}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} onClick={() => { setCaption(offer.caption); setLink(offer.link); setChannels(offer.channels as Channel[]); clearBackup(localStorage, backupId); setOffer(null); }}>Put it back</button>
            <button type="button" className="min-h-11 px-3 font-medium underline" onClick={() => { clearBackup(localStorage, backupId); setOffer(null); }}>Discard it</button>
          </div>
        </div>
      )}

      {error && <div ref={errRef} tabIndex={-1} className={REVEAL_MARGIN}><Alert>{error}</Alert></div>}

      {!picking && (
        <div className="sticky bottom-[var(--tabbar-h)] z-20 -mx-1 flex items-center gap-2 border-t border-neutral-200 bg-white p-2 md:bottom-0 dark:border-neutral-800 dark:bg-neutral-950">
          <BusyButton type="submit" busy={busy} busyLabel="Adding…">Add post</BusyButton>
          {!chosen && <span className="text-sm text-neutral-600 dark:text-neutral-400">Adds a draft that needs a {noun}.</span>}
        </div>
      )}
    </form>
  );
}

function Preview({ kind, chosen }: { kind: ItemKind; chosen: Chosen | null }) {
  const box = 'grid w-full place-items-center overflow-hidden rounded-md bg-neutral-100 dark:bg-neutral-900';
  if (!chosen) {
    return <div className={`${box} min-h-32 border border-dashed border-neutral-400 p-3 text-center text-sm`}>{kind === 'reel' ? 'Needs a Reel' : 'Needs a photo'}</div>;
  }
  if (chosen.media.type === 'photo') return <VariantThumb variantId={chosen.media.variantId} className="max-h-72 w-full rounded-md" />;
  const r = chosen.reel;
  return (
    <div className="grid gap-1">
      <div className={`${box} relative mx-auto aspect-[9/16] w-40`}>
        {r?.poster_url ? <LoadingImage src={r.poster_url} alt="" className="size-full" /> : <span aria-hidden className="text-2xl">▶</span>}
        {r?.duration_ms ? <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-xs text-white">{reelLength(r.duration_ms)}</span> : null}
      </div>
      {r && <p className="truncate text-sm font-medium">{reelTitle(r)}</p>}
    </div>
  );
}
