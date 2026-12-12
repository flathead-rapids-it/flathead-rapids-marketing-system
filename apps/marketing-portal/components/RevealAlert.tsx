'use client';

import { useEffect, useRef } from 'react';
import { Alert } from './ui';
import { REVEAL_MARGIN, scrollBehavior } from '../lib/scroll';

/**
 * An Alert for the result of a click. It scrolls into view when it first shows, so an error from a button
 * far down the page is not left off screen. Use it only for errors a click caused, not for page-load errors.
 */
export default function RevealAlert({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'nearest', behavior: scrollBehavior() });
  }, []);
  return (
    <div ref={box} className={REVEAL_MARGIN}>
      <Alert>{children}</Alert>
    </div>
  );
}
