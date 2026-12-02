'use client';

import { useState } from 'react';
import { useApi } from './Shell';
import { Alert, msg, primary, secondary } from './ui';
import type { Campaign, PostNowResult } from '../lib/api';
import { DEFAULT_DRY_RUN, REAL_POST_WARNING, isReelCampaign } from '../lib/campaigns';

/** Post an approved campaign. Dry run is on by default; a real post needs a confirmation. */
export default function PostNow({ campaign, onDone }: { campaign: Campaign; onDone: (c: Campaign | undefined) => void }) {
  const api = useApi();
  const [dryRun, setDryRun] = useState(DEFAULT_DRY_RUN);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ r: PostNowResult; dry: boolean } | null>(null);

  async function run() {
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const r = await api.postNow(campaign.id, dryRun);
      setResult({ r, dry: dryRun });
      onDone(r.campaign);
    } catch (e) {
      setError(msg(e, 'Could not post.'));
    } finally {
      setBusy(false);
    }
  }

  const reel = isReelCampaign(campaign);
  const planned = result?.r.publish?.planned_requests?.length ?? 0;
  const posts = result?.r.publish?.posts ?? [];

  return (
    <section aria-label="Post now" className="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Post now</h3>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} className="size-5" />
        Dry run (practice only, nothing is posted)
      </label>
      {reel && <p className="text-sm text-neutral-600 dark:text-neutral-400">Reel: music plays on Instagram only. Facebook posts the video with no music track.</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => (dryRun ? void run() : setConfirming(true))}
        className={dryRun ? primary : 'min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50'}
      >
        {busy ? 'Working…' : dryRun ? 'Run practice post' : 'Post for real…'}
      </button>
      {error && <Alert>{error}</Alert>}
      {result && (
        <div aria-live="polite" className="rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
          {result.dry ? (
            <p>Practice run done. Nothing was posted. {planned} request{planned === 1 ? '' : 's'} would be sent to Meta.</p>
          ) : (
            <p>{reel ? 'Sent. Meta is processing the Reel. This can take a few minutes. See Post history for the result.' : 'Sent. See Post history for the result.'}</p>
          )}
          {posts.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {posts.map((p) => (
                <li key={p.id}>{p.channel}: {p.status}{p.error ? ` (${p.error})` : ''}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {confirming && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="confirm-title"
          aria-describedby="confirm-body"
          className="fixed inset-0 z-20 flex items-center justify-center bg-black/60 p-4"
          onKeyDown={(e) => e.key === 'Escape' && setConfirming(false)}
        >
          <div className="grid max-w-md gap-4 rounded-lg bg-white p-5 dark:bg-neutral-950">
            <h4 id="confirm-title" className="text-lg font-semibold">Post for real?</h4>
            <p id="confirm-body"><strong>{REAL_POST_WARNING}</strong> It cannot be taken back from here.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus onClick={() => setConfirming(false)} className={secondary}>Cancel</button>
              <button type="button" onClick={run} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white">Post publicly</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
