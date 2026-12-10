'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { getNetwork, startNetworkWatch, subscribeNetwork } from '../lib/network';

// Fixed to the top and out of the page flow, so it never shifts the layout (no CLS). z-[75]: above the
// toast host (z-[70]) so the words are never hidden, below nothing else that matters.
// The words stay honest: the browser's online flag is a guess, so it says "looks offline".

const SERVER = { online: true, slow: false };

export default function NetworkBanner() {
  const net = useSyncExternalStore(subscribeNetwork, getNetwork, () => SERVER);
  useEffect(() => startNetworkWatch(), []);

  const text = !net.online
    ? 'You look offline. Changes may not save until you are back.'
    : net.slow
      ? 'Your connection looks slow. Pages may take a while.'
      : '';

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-0 z-[75] flex justify-center pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]"
    >
      {text ? (
        <p
          data-network-banner={net.online ? 'slow' : 'offline'}
          className="pointer-events-auto m-1 rounded-md bg-amber-300 px-3 py-2 text-center text-sm font-medium text-neutral-900 shadow"
        >
          {text}
        </p>
      ) : null}
    </div>
  );
}
