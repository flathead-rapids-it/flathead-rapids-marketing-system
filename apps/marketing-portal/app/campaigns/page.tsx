'use client';

import { useEffect } from 'react';
import Shell from '../../components/Shell';

/** Campaigns are Objectives now. Old links land here and move on. */
export default function CampaignsMoved() {
  useEffect(() => {
    window.location.replace('/objectives/');
  }, []);
  return (
    <Shell>
      <main className="mx-auto grid max-w-md gap-3 p-4">
        <h1 className="text-xl font-semibold">Campaigns are now Objectives</h1>
        <p>An objective is what the club wants to reach. It holds the posts and Reels that work toward it.</p>
        <a href="/objectives/" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-4 font-semibold text-white">Open Objectives</a>
      </main>
    </Shell>
  );
}
