'use client';

import { useState } from 'react';
import { useApi } from './Shell';
import { Alert, input, primary } from './ui';
import type { CampaignPost, Channel, PostKind } from '../lib/api';
import { CAPTION_MAX, POST_KIND_LABEL, newPostProblem, postErrorText } from '../lib/campaignPosts';

/** Add another post to a draft campaign: kind, channels and caption. Photo or Reel is attached after, in the post. */
export default function AddPost({ campaignId, defaultChannels, onAdded, onCancel }: { campaignId: string; defaultChannels: Channel[]; onAdded: (p: CampaignPost) => void; onCancel: () => void }) {
  const api = useApi();
  const [kind, setKind] = useState<PostKind | ''>('');
  const [channels, setChannels] = useState<Channel[]>(defaultChannels);
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = newPostProblem({ kind, channels, caption });
    if (problem || !kind) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      onAdded(await api.createPost(campaignId, { kind, channels, caption }));
    } catch (err) {
      setError(postErrorText(err, 'Could not add the post.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label="Add a post" className="grid gap-3 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h4 className="font-semibold">Add a post</h4>
      <fieldset className="grid gap-1 text-sm">
        <legend className="mb-1">Kind of post</legend>
        {(Object.keys(POST_KIND_LABEL) as PostKind[]).map((k) => (
          <label key={k} className="flex min-h-11 items-center gap-2">
            <input type="radio" name="new-post-kind" checked={kind === k} onChange={() => setKind(k)} className="size-5" />
            {POST_KIND_LABEL[k]}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-1 text-sm">
        <legend className="mb-1">Post to</legend>
        {(['facebook', 'instagram'] as Channel[]).map((c) => (
          <label key={c} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={channels.includes(c)} onChange={() => setChannels((l) => (l.includes(c) ? l.filter((x) => x !== c) : [...l, c]))} className="size-5" />
            {c === 'facebook' ? 'Facebook' : 'Instagram'}
          </label>
        ))}
      </fieldset>
      <label className="grid gap-1 text-sm">
        Caption
        <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={3} maxLength={CAPTION_MAX} className={`${input} py-2`} />
      </label>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={primary}>{busy ? 'Adding…' : 'Add post'}</button>
        <button type="button" onClick={onCancel} className="min-h-11 px-3 font-medium underline">Cancel</button>
      </div>
    </form>
  );
}
