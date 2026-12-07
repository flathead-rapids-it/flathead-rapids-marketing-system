'use client';

import { useEffect, useState } from 'react';
import Wait from '../components/Wait';
import { WAIT_NOTICE_MS, errorText } from '../lib/pageError';

/** Page-level error screen: what happened (with the HTTP status where known) and a 44 px Try again. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [trying, setTrying] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!trying) return;
    const t = setTimeout(() => setSlow(true), WAIT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [trying]);
  return (
    <main className="mx-auto grid w-full min-w-0 max-w-md content-start gap-4 p-6">
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p role="alert" className="break-words text-neutral-700 dark:text-neutral-300">{errorText(error)}</p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={trying}
          onClick={() => { setTrying(true); reset(); }}
          className="min-h-12 rounded-lg bg-brand px-6 font-semibold text-white disabled:opacity-60"
        >
          Try again
        </button>
        <a href="/" className="grid min-h-12 place-items-center rounded-lg border border-neutral-300 px-6 font-semibold dark:border-neutral-700">Go to the start</a>
      </div>
      <div className="min-h-16"><Wait active={slow} message="Trying again" scroll={false} /></div>
    </main>
  );
}
