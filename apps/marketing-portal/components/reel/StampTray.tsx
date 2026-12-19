'use client';

/* eslint-disable @next/next/no-img-element -- local SVG files and signed Library links */
import { useEffect, useState } from 'react';
import { useApi } from '../Shell';
import Wait from '../Wait';
import { secondary as btn } from '../ui';
import { photoQuery } from '../../lib/postImages';
import type { Asset } from '../../lib/api';
import { FRAME_LABEL, FRAME_NAMES, STAMP_GROUPS, STAMP_LABEL, type NewOverlay } from '../../lib/reel-overlays';
import { frameUrl, stampUrl } from '../../lib/preview/overlays';

const tile = 'grid min-h-16 min-w-0 justify-items-center gap-1 rounded-lg border border-neutral-300 p-1 text-xs font-medium active:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:active:bg-neutral-900';

/** The Library photos a logo can come from: search, tap one. A logo is any photo (a PNG with a clear background looks best). */
function LogoChooser({ onPick, onBack }: { onPick: (assetId: string) => void; onBack: () => void }) {
  const api = useApi();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Asset[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setRows(null);
    setError(null);
    const t = setTimeout(() => {
      api.librarySearch(photoQuery(q)).then((p) => { if (live) setRows(p.data); }).catch(() => { if (live) setError('The Library did not answer.'); });
    }, q ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q, tries]); // eslint-disable-line react-hooks/exhaustive-deps -- api is stable
  return (
    <div className="grid gap-2" data-testid="logo-chooser">
      <div className="flex items-center gap-2">
        <button type="button" className={btn} onClick={onBack}>Back</button>
        <input type="search" aria-label="Search the Library for a logo" placeholder="Search the Library" value={q} onChange={(e) => setQ(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-300 px-2 dark:border-neutral-700 dark:bg-neutral-900" />
      </div>
      <Wait active={rows === null && !error} message="Loading your Library photos" error={error} onRetry={() => setTries((n) => n + 1)} scroll={false} />
      {rows && rows.length === 0 && <p className="text-sm text-neutral-700 dark:text-neutral-300">No photos found.</p>}
      <ul className="grid grid-cols-4 gap-2">
        {(rows ?? []).map((a) => (
          <li key={a.id}>
            <button type="button" aria-label={`Use ${a.title || a.original_name} as the logo`} onClick={() => onPick(a.id)} className="block aspect-square w-full overflow-hidden rounded-lg border border-neutral-300 bg-[repeating-conic-gradient(#ddd_0_25%,#fff_0_50%)] bg-[length:12px_12px] dark:border-neutral-700">
              {a.thumb_url ? <img src={a.thumb_url} alt="" className="size-full object-contain" /> : <span className="grid size-full place-items-center text-xs">No preview</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The tray: 16 stamps in four groups, four frames, text, and a logo from the Library. Tap one and it lands on the preview at the playhead for 2 s.
 * `full` greys the buttons and says why.
 */
export default function StampTray({ onPick, full, count, max, onClose }: { onPick: (p: NewOverlay) => void; full: boolean; count: number; max: number; onClose?: () => void }) {
  const [logo, setLogo] = useState(false);
  if (logo) return <LogoChooser onPick={(id) => { setLogo(false); onPick({ kind: 'logo', asset_id: id }); }} onBack={() => setLogo(false)} />;
  return (
    <div className="grid gap-3" data-testid="stamp-tray">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-neutral-700 dark:text-neutral-300">Tap one to put it on the picture. {count} of {max} used.</p>
        {onClose && <button type="button" className={btn} onClick={onClose}>Close</button>}
      </div>
      {full && <p role="alert" className="rounded-md bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">A Reel can have at most {max} overlays. Remove one to add another.</p>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={full} onClick={() => onPick({ kind: 'text' })} className={`${tile} font-semibold`}><span aria-hidden className="text-2xl leading-none">Aa</span>Add text</button>
        <button type="button" disabled={full} onClick={() => setLogo(true)} className={`${tile} font-semibold`}><span aria-hidden className="text-2xl leading-none">▣</span>Logo from the Library</button>
      </div>
      {STAMP_GROUPS.map((g) => (
        <section key={g.label} aria-label={g.label} className="grid gap-1">
          <h3 className="text-sm font-semibold">{g.label}</h3>
          <ul className="grid grid-cols-4 gap-2">
            {g.names.map((n) => (
              <li key={n}>
                <button type="button" disabled={full} onClick={() => onPick({ kind: 'stamp', name: n })} className={`${tile} w-full`} aria-label={`Add ${STAMP_LABEL[n]} stamp`}>
                  <img src={stampUrl(n)} alt="" width={40} height={40} className="size-10" />
                  <span className="truncate">{STAMP_LABEL[n]}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <section aria-label="Frames" className="grid gap-1">
        <h3 className="text-sm font-semibold">Frames</h3>
        <ul className="grid grid-cols-4 gap-2">
          {FRAME_NAMES.map((n) => (
            <li key={n}>
              <button type="button" disabled={full} onClick={() => onPick({ kind: 'frame', name: n })} className={`${tile} w-full`} aria-label={`Add ${FRAME_LABEL[n]} frame`}>
                <img src={frameUrl(n)} alt="" width={27} height={48} className="h-12 w-[27px] bg-neutral-500" />
                <span className="truncate">{FRAME_LABEL[n]}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
