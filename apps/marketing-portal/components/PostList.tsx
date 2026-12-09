'use client';

import { useCallback, useEffect, useState } from 'react';
import AddPost from './AddPost';
import CopyLink from './CopyLink';
import IdChip from './IdChip';
import NotFound from './NotFound';
import PostNow from './PostNow';
import PostPhoto from './PostPhoto';
import Schedule from './Schedule';
import VariantThumb from './VariantThumb';
import { AttachReel, ReelCard } from './CampaignReel';
import { useApi } from './Shell';
import { useQueryParam } from './useQueryParam';
import { Alert, input, secondary } from './ui';
import type { Campaign, CampaignPost, Channel } from '../lib/api';
import {
  MAX_POSTS, POST_KIND_LABEL, POST_STATE_LABEL, canEditPosts, captionSnippet, channelsText, missingForSubmit, patchFor, postErrorText, postSummary, selectPost,
} from '../lib/campaignPosts';
import { setParams } from '../lib/deeplink';

/** One extra post: its content, caption and channels, schedule and Post now. */
function PostPanel({ campaign, post, decider, onChanged, onClosed }: { campaign: Campaign; post: CampaignPost; decider: boolean; onChanged: () => void; onClosed: () => void }) {
  const api = useApi();
  const editable = canEditPosts(campaign.status, decider);
  const [caption, setCaption] = useState(post.caption);
  const [channels, setChannels] = useState<Channel[]>(post.channels);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const patch = patchFor(post, { caption, channels });
  const dirty = Object.keys(patch).length > 0;

  async function run(fn: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(postErrorText(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  const photo = post.assets[0];
  const missing = missingForSubmit(post);
  const live = campaign.status === 'approved' && decider;

  return (
    <section aria-label="Post" className="grid gap-3 rounded-lg border border-brand p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-semibold">{POST_KIND_LABEL[post.kind]}</h4>
        <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium dark:bg-neutral-800">{POST_STATE_LABEL[post.state]}</span>
        <button type="button" onClick={onClosed} className="ml-auto min-h-11 px-3 font-medium underline">Close</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={post.id} label="Post ID" showLabel />
        <CopyLink params={{ id: campaign.id, post: post.id }} label="Copy link" />
      </div>

      {editable ? (
        <form onSubmit={(e) => { e.preventDefault(); void run(() => api.updatePost(campaign.id, post.id, patch), 'Could not save the post.'); }} className="grid gap-3">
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
            <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={3} maxLength={2200} className={`${input} py-2`} />
          </label>
          <button type="submit" disabled={busy || !dirty} className={`${secondary} self-start`}>{busy ? 'Saving…' : 'Save post'}</button>
        </form>
      ) : (
        <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-sm">
          <dt className="text-neutral-500">Post to</dt>
          <dd>{channelsText(post.channels)}</dd>
          <dt className="text-neutral-500">Caption</dt>
          <dd className="whitespace-pre-wrap break-words">{post.caption || '—'}</dd>
        </dl>
      )}

      {post.kind === 'image' ? (
        <div className="grid gap-2">
          {photo ? <VariantThumb variantId={photo.asset_variant_id} className="aspect-square w-40 rounded-md" /> : <p className="text-sm text-neutral-500">No photo yet.</p>}
          {editable && !picking && (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => setPicking(true)} className={secondary}>{photo ? 'Use a different photo' : 'Choose a photo'}</button>
              {photo && <button type="button" disabled={busy} onClick={() => void run(() => api.removePostAsset(campaign.id, post.id, photo.asset_variant_id), 'Could not remove the photo.')} className={secondary}>Remove photo</button>}
            </div>
          )}
          {editable && picking && (
            <div className="grid gap-2">
              <PostPhoto
                campaignId={campaign.id}
                postId={post.id}
                replace={photo?.asset_variant_id}
                onChosen={() => { setPicking(false); onChanged(); }}
              />
              <button type="button" onClick={() => setPicking(false)} className="min-h-11 self-start px-3 font-medium underline">Cancel</button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-2">
          {post.reel ? <ReelCard renderId={post.reel.render_id} targets={post.channels} reel={post.reel} /> : <p className="text-sm text-neutral-500">No Reel attached yet.</p>}
          {editable && (
            <a href={`/reels/new/?campaign=${campaign.id}&post=${post.id}`} className={`${secondary} grid place-items-center self-start px-4`}>
              Make a new Reel for this post
            </a>
          )}
          {editable && <AttachReel campaignId={campaign.id} postId={post.id} keep={post.reel ? { ...post.reel, campaign_id: campaign.id } : null} onAttached={() => onChanged()} />}
        </div>
      )}

      {missing.length > 0 && <p role="status" className="text-sm text-amber-900 dark:text-amber-200">Needs {missing.join(', ')} before the campaign can be submitted.</p>}
      {error && <Alert>{error}</Alert>}

      {editable && !deleting && <button type="button" disabled={busy} onClick={() => setDeleting(true)} className={`${secondary} self-start`}>Delete post…</button>}
      {deleting && (
        <div role="alertdialog" aria-label="Delete this post" className="grid gap-2 rounded-md border border-red-300 p-3 text-sm dark:border-red-800">
          <p>Delete this post? This cannot be undone.</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void run(async () => { await api.deleteCampaignPost(campaign.id, post.id); onClosed(); }, 'Could not delete the post.')} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">
              {busy ? 'Deleting…' : 'Yes, delete it'}
            </button>
            <button type="button" disabled={busy} onClick={() => setDeleting(false)} className="min-h-11 px-3 font-medium underline">Keep it</button>
          </div>
        </div>
      )}

      {live && missing.length === 0 && (
        <>
          <Schedule campaign={{ ...campaign, targets: post.channels, post_kind: post.kind }} postId={post.id} onChanged={onChanged} />
          <PostNow campaign={{ ...campaign, targets: post.channels, post_kind: post.kind }} postId={post.id} onDone={() => onChanged()} />
        </>
      )}
    </section>
  );
}

/**
 * The posts of a campaign. The campaign's own post comes first and is changed with the campaign's own screen.
 * ?post=<id> opens one post and survives reload, Back and a shared link.
 */
export default function PostList({ campaign, decider, onChanged }: { campaign: Campaign; decider: boolean; onChanged: () => void }) {
  const api = useApi();
  const [posts, setPosts] = useState<CampaignPost[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [param, , urlReady] = useQueryParam('post');
  const [loadKey, setLoadKey] = useState(0);

  useEffect(() => {
    let live = true;
    api
      .campaignPosts(campaign.id)
      .then((r) => live && (setPosts(r.data), setError(null)))
      .catch((e) => live && setError(postErrorText(e, 'Could not load the posts.')));
    return () => {
      live = false;
    };
  }, [api, campaign.id, campaign.status, loadKey]);

  const reload = useCallback(() => { setLoadKey((k) => k + 1); onChanged(); }, [onChanged]);
  const open = (id: string | null) => setParams({ post: id }, id ? 'push' : 'replace');

  if (error) return <Alert>{error}</Alert>;
  if (!posts) return <p aria-live="polite" className="text-sm">Loading posts…</p>;

  const picked = selectPost(posts, param);
  const editable = canEditPosts(campaign.status, decider);

  return (
    <section aria-label="Posts" className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Posts ({posts.length})</h3>
        {editable && !adding && posts.length < MAX_POSTS && <button type="button" onClick={() => setAdding(true)} className={`${secondary} ml-auto`}>Add a post</button>}
      </div>
      {posts.length === 1 && <p className="text-sm text-neutral-600 dark:text-neutral-400">This campaign has one post, the campaign itself. Add more posts to send a Reel and a photo post together.</p>}
      <ul className="grid gap-2">
        {posts.map((p) => (
          <li key={p.id} className={`rounded-lg border p-3 ${picked !== 'none' && picked !== 'missing' && picked.id === p.id ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'}`}>
            <div className="flex flex-wrap items-center gap-2">
              <IdChip id={p.id} label="Post ID" />
              <span className="rounded bg-neutral-100 px-2 py-0.5 text-xs font-medium dark:bg-neutral-800">{POST_STATE_LABEL[p.state]}</span>
              {p.legacy && <span className="text-xs text-neutral-600 dark:text-neutral-400">The campaign itself</span>}
            </div>
            <p className="mt-1 text-sm">{postSummary(p)}</p>
            {p.caption && <p className="mt-1 break-words text-sm text-neutral-600 dark:text-neutral-400">{captionSnippet(p.caption)}</p>}
            {!p.legacy && <button type="button" onClick={() => open(p.id)} className="mt-1 min-h-11 font-medium underline">Open post</button>}
          </li>
        ))}
      </ul>
      {adding && editable && (
        <AddPost
          campaignId={campaign.id}
          defaultChannels={campaign.targets ?? []}
          onCancel={() => setAdding(false)}
          onAdded={(p) => { setAdding(false); reload(); open(p.id); }}
        />
      )}
      {urlReady && picked === 'missing' && param && <NotFound what="post" id={param} backHref={`/campaigns/?id=${encodeURIComponent(campaign.id)}`} backLabel="Back to this campaign" />}
      {picked !== 'none' && picked !== 'missing' && (picked.legacy
        ? <p className="text-sm">This post is the campaign itself. {editable ? 'Change it with Edit above.' : ''}</p>
        : <PostPanel key={picked.id} campaign={campaign} post={picked} decider={decider} onChanged={reload} onClosed={() => open(null)} />)}
    </section>
  );
}
