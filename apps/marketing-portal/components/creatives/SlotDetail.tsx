'use client';

import { useEffect, useRef, useState } from 'react';
import { REVEAL_MARGIN } from '../../lib/scroll';
import { BusyButton, secondary } from '../ui';
import CopyLink from '../CopyLink';
import { checkView, countChecks, fileName, sortChecks, staleText, statusView, type Card, type Master, type VariantFiles } from './model';
import { StatusChip, VariantChip, card as box, muted } from './parts';
import Preview from './Preview';
import { SlotIds } from './SlotCard';
import type { CreativesSource, PreviewMusic } from './source';
import { facts } from './model';
import { setParams } from '../../lib/deeplink';

const dl = `${secondary} inline-flex items-center justify-center text-sm`;

/** One ad size: the preview, the safe-zone toggle, every check with its number, downloads and Re-make. */
export default function SlotDetail({
  card, master, source, music, safe, focusCheck, working, onMake,
}: {
  card: Card;
  master: Master;
  source: CreativesSource;
  music: PreviewMusic;
  safe: boolean;
  /** Rule id from ?check=, scrolled to and marked when present. */
  focusCheck: string | null;
  working: boolean;
  onMake: (slotId: string) => void;
}) {
  const { slot, variant, stale } = card;
  const [files, setFiles] = useState<VariantFiles | null>(null);
  const done = useRef<HTMLDivElement>(null);
  const hasFile = !!variant?.storage_key;
  const vid = variant?.id;
  const vst = variant?.updated_at;

  useEffect(() => {
    let off = false;
    setFiles(null);
    if (!vid || !hasFile) return;
    source.files(master.id, vid).then((f) => !off && setFiles(f)).catch(() => !off && setFiles({ url: null, poster_url: null }));
    return () => { off = true; };
  }, [source, master.id, vid, hasFile, vst]);

  useEffect(() => {
    if (!focusCheck) return;
    document.getElementById(`check-${focusCheck}`)?.scrollIntoView?.({ block: 'center' });
  }, [focusCheck, variant?.checks.length]);

  const checks = sortChecks(variant?.checks ?? []);
  const n = countChecks(checks);
  const firstBad = checks.find((c) => !c.ok);
  const view = statusView(variant);
  const silent = master.audio_policy === 'none' || variant?.profile === 'silent';

  return (
    <article className="grid min-w-0 gap-4" aria-label={slot.label}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setParams({ slot: null, check: null, safe: null }, 'push')} className={secondary}>← All ad sizes</button>
        <CopyLink params={{ id: master.id, tab: 'slots', slot: slot.id, safe: safe ? '1' : null, check: focusCheck }} />
      </div>
      <header className="grid gap-2">
        <h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{slot.label}</h2>
        <p className={muted}>{facts(slot, variant)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <VariantChip v={variant} />
          {stale && <StatusChip view={{ label: 'Out of date', icon: '!', tone: 'warn', hint: stale }} />}
        </div>
        <p className="text-sm">{stale ? staleText(variant?.stale_reason ?? null) : view.hint}</p>
        <SlotIds master={master} card={card} />
      </header>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-label="Preview" className={`${box} grid content-start gap-3 p-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Preview</h3>
            <button type="button" aria-pressed={safe} onClick={() => setParams({ safe: safe ? null : '1' })} className={`${secondary} text-sm`}>
              {safe ? 'Safe zone: on' : 'Safe zone: off'}
            </button>
          </div>
          <Preview slot={slot} files={hasFile ? files : { url: null, poster_url: null }} music={music} safe={safe} />
        </section>

        <div className="grid min-w-0 content-start gap-4">
          <section aria-label="Files" className={`${box} grid gap-3 p-3`}>
            <h3 className="font-semibold">Files</h3>
            <div className="flex flex-wrap gap-2">
              {variant && files?.url ? (
                <a href={files.url} download={fileName(variant)} className={dl}>{silent ? 'Download ad file (silent)' : 'Download ad file'}</a>
              ) : (
                <button type="button" disabled className={dl}>Download ad file</button>
              )}
              {variant && files?.poster_url ? (
                <a href={files.poster_url} download={`${fileName(variant)}.poster.jpg`} className={dl}>Download poster</a>
              ) : (
                <button type="button" disabled className={dl}>Download poster</button>
              )}
              {slot.kind !== 'text' && (
                <BusyButton variant="secondary" busy={working} busyLabel="Making…" onClick={() => onMake(slot.id)} className="text-sm">
                  {variant ? 'Re-make this size' : 'Make this size'}
                </BusyButton>
              )}
            </div>
            {!hasFile && <p className={`text-sm ${muted}`}>There is no file for this size yet.</p>}
          </section>

          <div ref={done} id="slot-result" tabIndex={-1} className={`${REVEAL_MARGIN} ${box} grid gap-3 p-3 outline-none`} aria-live="polite">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">Checks</h3>
              <p className={`text-sm ${muted}`}>{checks.length ? `${n.pass} pass, ${n.warn} warning, ${n.fail} fail` : 'No checks yet'}</p>
            </div>
            {firstBad && (
              <button type="button" onClick={() => { setParams({ check: firstBad.rule }); document.getElementById(`check-${firstBad.rule}`)?.scrollIntoView?.({ block: 'center' }); }} className={`${secondary} w-fit text-sm`}>
                Show the first problem
              </button>
            )}
            {checks.length === 0 && <p className={`text-sm ${muted}`}>{variant ? view.hint : 'Make this size to see its checks.'}</p>}
            <ul className="grid gap-2">
              {checks.map((c) => {
                const cv = checkView(c);
                const tone = cv.state === 'fail' ? 'border-red-700' : cv.state === 'warn' ? 'border-amber-600' : 'border-neutral-300 dark:border-neutral-700';
                return (
                  <li key={c.rule} id={`check-${c.rule}`} data-state={cv.state} className={`grid gap-1 rounded-md border-2 p-3 scroll-mt-4 ${tone} ${focusCheck === c.rule ? 'ring-2 ring-brand' : ''}`}>
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      <span aria-hidden>{cv.icon}</span>
                      <span>{cv.label}</span>
                      <code className="font-mono text-sm">{c.rule}</code>
                      {c.tag && <span className={`text-xs ${muted}`}>({c.tag})</span>}
                    </p>
                    <p className="text-sm [overflow-wrap:anywhere]">{c.message}</p>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
    </article>
  );
}
