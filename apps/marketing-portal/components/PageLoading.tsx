'use client';

import { useEffect, useState } from 'react';
import Wait from './Wait';
import { WAIT_NOTICE_MS } from '../lib/pageError';

/**
 * Shown while a page loads. Fixed-height placeholders keep the width and height steady.
 * After 3 seconds it adds the shared Wait notice, so a slow load never looks stuck.
 */
export default function PageLoading({ message = 'Loading the page' }: { message?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), WAIT_NOTICE_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <main aria-busy="true" className="mx-auto grid w-full min-w-0 max-w-5xl grid-cols-1 content-start gap-4 p-4">
      <div aria-hidden className="h-7 w-1/2 rounded bg-neutral-200 dark:bg-neutral-800" />
      <div aria-hidden className="h-24 rounded-lg bg-neutral-200 dark:bg-neutral-800" />
      <div aria-hidden className="h-24 rounded-lg bg-neutral-200 dark:bg-neutral-800" />
      <div className="min-h-16">
        <Wait active={slow} message={message} usually="This is taking longer than usual." scroll={false} />
        {!slow && <p role="status" className="sr-only">{message}</p>}
      </div>
    </main>
  );
}
