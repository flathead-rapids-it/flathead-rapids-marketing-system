import type { Metadata } from 'next';
import { Suspense } from 'react';
import UnsubscribeView from './UnsubscribeView';

// A public page: no sign-in, no maintenance gate, not for search engines, and it never sends the link on to anyone else.
export const metadata: Metadata = {
  title: 'Email settings | Flathead Rapids Youth Soccer',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function UnsubscribePage() {
  return (
    <main className="flex min-h-dvh w-full flex-col gap-6 px-4 py-6 md:px-10 md:py-12">
      <Suspense fallback={<p role="status">Loading…</p>}>
        <UnsubscribeView />
      </Suspense>
    </main>
  );
}
