'use client';

/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */

import { useCallback, useEffect, useState } from 'react';

/**
 * A picture in a box that keeps its size while it loads. A spinner shows until the picture is drawn.
 * If it fails, the box says so and has a Retry button. `placeholder` (a small copy) shows under the spinner.
 * Give the box its size with className (an aspect ratio, or a height); the picture fills it.
 */
export default function LoadingImage({
  src,
  alt,
  className = '',
  fit = 'cover',
  placeholder,
  eager = false,
  compact = false,
}: {
  src: string;
  alt: string;
  /** Size and shape of the box, for example `aspect-square w-full` or `size-12`. */
  className?: string;
  fit?: 'cover' | 'contain';
  /** A small picture shown, blurred, while `src` loads. */
  placeholder?: string | null;
  /** Load now, not when it scrolls near. For the photo that is open. */
  eager?: boolean;
  /** A tiny box (a thumbnail): spinner and retry without words. */
  compact?: boolean;
}) {
  const [state, setState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => setState('loading'), [src]);
  // A cached picture can finish before React listens. Check once the element exists.
  const ref = useCallback((el: HTMLImageElement | null) => {
    if (el?.complete && el.naturalWidth > 0) setState('loaded');
  }, []);
  const object = fit === 'cover' ? 'object-cover' : 'object-contain';

  return (
    <div className={`relative overflow-hidden bg-neutral-100 dark:bg-neutral-900 ${className}`}>
      {state !== 'loaded' && placeholder && state === 'loading' && <img src={placeholder} alt="" aria-hidden className={`absolute inset-0 size-full ${object} blur-sm`} />}
      {state !== 'error' && (
        <img
          key={`${src}#${attempt}`}
          ref={ref}
          src={src}
          alt={alt}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          onLoad={() => setState('loaded')}
          onError={() => setState('error')}
          className={`absolute inset-0 size-full ${object} transition-opacity duration-200 ${state === 'loaded' ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
      {state === 'loading' && (
        <div role="status" aria-label="Loading photo" className="absolute inset-0 grid place-items-center">
          <span aria-hidden className="size-6 rounded-full border-2 border-neutral-300 border-t-brand motion-safe:animate-spin dark:border-neutral-600 dark:border-t-brand" />
        </div>
      )}
      {state === 'error' && (
        <div role="alert" className="absolute inset-0 grid place-items-center p-1 text-center text-xs text-neutral-600 dark:text-neutral-400">
          <div className="grid gap-1">
            {!compact && <span>Could not load this photo.</span>}
            <button type="button" onClick={() => { setState('loading'); setAttempt((a) => a + 1); }} className="min-h-8 rounded border border-neutral-400 px-2 font-medium">
              Retry
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
