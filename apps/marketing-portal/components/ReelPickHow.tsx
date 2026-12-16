'use client';

import { MAX_PHOTOS, MIN_PHOTOS } from '../lib/reels';

const card = 'grid min-h-11 content-start gap-1 rounded-lg border-2 border-neutral-300 p-4 text-left hover:border-brand focus-visible:border-brand dark:border-neutral-700';

/** What goes in the Reel (photos or one video), and for photos the first question: pick for me, or I'll choose. */
export default function ReelPickHow({ kind, onKind, picked, onAuto, onManual, onReview }: {
  kind: 'slideshow' | 'video';
  onKind: (k: 'slideshow' | 'video') => void;
  picked: number;
  onAuto: () => void;
  onManual: () => void;
  onReview: () => void;
}) {
  return (
    <section aria-label="How to pick" className="grid gap-4">
      <fieldset className="flex flex-wrap gap-3 text-sm">
        <legend className="mb-1 font-medium">What goes in the Reel?</legend>
        {(['slideshow', 'video'] as const).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2">
            <input type="radio" name="kind" checked={kind === k} onChange={() => onKind(k)} className="size-5" />
            {k === 'slideshow' ? `Photos (${MIN_PHOTOS} to ${MAX_PHOTOS})` : 'One video'}
          </label>
        ))}
      </fieldset>
      {kind === 'slideshow' && (<>
      <h2 className="text-base font-semibold">How do you want to pick the photos?</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <button type="button" onClick={onAuto} className={card}>
          <span className="font-semibold">Pick for me</span>
          <span className="text-sm text-neutral-700 dark:text-neutral-300">Choose a mood. The maker picks and orders photos from the Library. You can change them next.</span>
        </button>
        <button type="button" onClick={onManual} className={card}>
          <span className="font-semibold">I&apos;ll choose</span>
          <span className="text-sm text-neutral-700 dark:text-neutral-300">Tap photos in the Library, in the order you want.</span>
        </button>
      </div>
      {picked > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          You already have {picked} {picked === 1 ? 'photo' : 'photos'} picked.
          <button type="button" onClick={onReview} className="min-h-11 font-medium text-brand underline dark:text-sky-400">Review them</button>
        </p>
      )}
      </>)}
    </section>
  );
}
