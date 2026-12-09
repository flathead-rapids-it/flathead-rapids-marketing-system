'use client';

import { useCallback, useEffect, useState } from 'react';
import CopyLink from './CopyLink';
import IdChip from './IdChip';
import NotFound from './NotFound';
import Wait from './Wait';
import { useQueryParam } from './useQueryParam';
import { useApi } from './Shell';
import { useAuth } from './AuthProvider';
import { AttachReel, ReelCard } from './CampaignReel';
import Duplicate from './Duplicate';
import EditCampaign from './EditCampaign';
import History from './History';
import NewCampaign from './NewCampaign';
import PostList from './PostList';
import PostNow from './PostNow';
import Schedule from './Schedule';
import VariantThumb from './VariantThumb';
import { Alert, StatusBadge, input, msg, primary, secondary } from './ui';
import { ApiError, type Campaign, type CampaignReel } from '../lib/api';
import { actionsFor, canCreateCampaign, isReelCampaign, isRenderId, canDecide, editErrorText, lifecycleErrorText, loadErrorKind } from '../lib/campaigns';
import { setParams } from '../lib/deeplink';
import { WAIT_NOTICE_MS } from '../lib/pageError';
import { formatWhen } from '../lib/library';

/** True once `active` has lasted 3 seconds, so a slow load gets the shared Wait notice. */
function useSlow(active: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) return setSlow(false);
    const t = setTimeout(() => setSlow(true), WAIT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [active]);
  return slow;
}

function CampaignDetail({ id, notice, onChanged, onDeleted, onDuplicated }: { id: string; notice?: string; onChanged: () => void; onDeleted: () => void; onDuplicated: (id: string, notice: string) => void }) {
  const api = useApi();
  const { account } = useAuth();
  const decider = canDecide(account);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [variantIds, setVariantIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<ReturnType<typeof loadErrorKind>>(null);
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  /** ?view=edit keeps the edit form across a reload and lets Back close it. */
  const [view] = useQueryParam('view');
  const editing = view === 'edit';
  const setEditing = (on: boolean) => setParams({ view: on ? 'edit' : null }, on ? 'push' : 'replace');
  const [loadKey, setLoadKey] = useState(0);
  const slow = useSlow(!campaign && !error);
  const [deleting, setDeleting] = useState(false);
  const [confirmRevise, setConfirmRevise] = useState(false);
  const [reel, setReel] = useState<CampaignReel | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([api.campaign(id), api.campaignAssets(id)])
      .then(([c, a]) => {
        if (!live) return;
        setCampaign(c);
        setVariantIds(a.data.map((x) => x.asset_variant_id));
        if (isReelCampaign(c))
          api.campaignReel(id).then((r) => live && setReel(r)).catch((e) => {
            if (live && !(e instanceof ApiError && e.status === 404)) setError(msg(e, 'Could not load the Reel.'));
          });
      })
      .catch((e) => live && (setErrorKind(loadErrorKind(e)), setError(msg(e, 'Could not load the campaign.'))));
    return () => {
      live = false;
    };
  }, [api, id, loadKey]);

  async function act(fn: () => Promise<Campaign>, words: (e: unknown) => string = (e) => msg(e, 'That did not work. Try again.')) {
    setBusy(true);
    setError(null);
    try {
      setCampaign(await fn());
      setRejecting(false);
      setConfirmRevise(false);
      setReason('');
      onChanged();
    } catch (e) {
      setError(words(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api.deleteCampaign(id);
      onDeleted();
    } catch (e) {
      setError(editErrorText(e));
      setBusy(false);
    }
  }

  if (!campaign) {
    if (errorKind) return <NotFound what="campaign" id={id} kind={errorKind} backHref="/campaigns/" backLabel="Back to Campaigns" />;
    if (error) return <Wait active={false} message="" error={error} onRetry={() => { setError(null); setLoadKey((k) => k + 1); }} scroll={false} />;
    return (
      <div aria-busy="true">
        <p role="status" className="sr-only">Loading the campaign</p>
        <Wait active={slow} message="Loading the campaign" usually="This is taking longer than usual." scroll={false} />
      </div>
    );
  }
  const isReel = isReelCampaign(campaign);
  const actions = actionsFor(campaign.status, decider, isReel);

  if (editing && actions.includes('edit'))
    return (
      <EditCampaign
        campaign={campaign}
        variantIds={variantIds}
        onVariantIds={setVariantIds}
        onSaved={(c) => {
          setCampaign(c);
          setEditing(false);
          onChanged();
        }}
        onCancel={() => setEditing(false)}
      />
    );

  return (
    <article className="grid max-w-3xl gap-4">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 break-words text-lg font-semibold">{campaign.name}</h2>
        <StatusBadge status={campaign.status} />
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <IdChip id={campaign.id} label="Campaign ID" showLabel />
        <CopyLink params={{ id: campaign.id }} label="Copy link" />
      </div>
      {notice && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">{notice}</p>}
      <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
        <dt className="text-neutral-500">Post to</dt>
        <dd>{campaign.targets?.length ? campaign.targets.map((t) => (t === 'facebook' ? 'Facebook' : 'Instagram')).join(' and ') : 'Not chosen'}</dd>
        <dt className="text-neutral-500">Created</dt>
        <dd>{formatWhen(campaign.created_at)}</dd>
        <dt className="text-neutral-500">Caption</dt>
        <dd className="whitespace-pre-wrap break-words">{campaign.caption || '—'}</dd>
      </dl>
      {campaign.status === 'rejected' && (
        <p role="status" className="whitespace-pre-wrap break-words rounded-md bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100">
          <strong>Rejected.</strong> {campaign.rejected_reason || 'No reason was given.'}
        </p>
      )}
      {isReel ? (
        <>
          {reel ? <ReelCard renderId={reel.render_id} targets={campaign.targets} reel={reel} /> : <p className="text-sm text-neutral-500">No Reel attached yet.</p>}
          {campaign.status === 'draft' && decider && <AttachReel campaignId={id} keep={reel} onAttached={setReel} />}
        </>
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Post images">
          {variantIds.map((v) => (
            <li key={v}><VariantThumb variantId={v} className="aspect-square w-full rounded-md" /></li>
          ))}
          {variantIds.length === 0 && <li className="col-span-full text-sm text-neutral-500">No post images.</li>}
        </ul>
      )}

      <PostList campaign={campaign} decider={decider} onChanged={() => { void api.campaign(id).then(setCampaign).catch(() => undefined); onChanged(); }} />

      {error && <Alert>{error}</Alert>}

      <div className="flex flex-wrap gap-2">
        {actions.includes('submit') && (
          <button type="button" disabled={busy || (isReel ? !reel : variantIds.length === 0)} onClick={() => act(() => api.submitCampaign(id))} className={primary}>
            Submit for approval
          </button>
        )}
        {actions.includes('revise') && (
          <button type="button" disabled={busy} onClick={() => act(() => api.reviseCampaign(id), lifecycleErrorText)} className={primary}>Revise</button>
        )}
        {actions.includes('revise_approved') && !confirmRevise && (
          <button type="button" disabled={busy} onClick={() => setConfirmRevise(true)} className={secondary}>Edit (needs new approval)</button>
        )}
        {actions.includes('withdraw') && (
          <button type="button" disabled={busy} onClick={() => act(() => api.withdrawCampaign(id), lifecycleErrorText)} className={secondary}>Withdraw</button>
        )}
        {actions.includes('edit') && (
          <button type="button" disabled={busy} onClick={() => setEditing(true)} className={secondary}>Edit</button>
        )}
        {actions.includes('delete') && !deleting && (
          <button type="button" disabled={busy} onClick={() => setDeleting(true)} className={secondary}>Delete…</button>
        )}
        {actions.includes('duplicate') && <Duplicate campaign={campaign} onDuplicated={onDuplicated} />}
        {actions.includes('approve') && (
          <button type="button" disabled={busy} onClick={() => act(() => api.approveCampaign(id))} className={primary}>Approve</button>
        )}
        {actions.includes('reject') && !rejecting && (
          <button type="button" disabled={busy} onClick={() => setRejecting(true)} className={secondary}>Reject…</button>
        )}
      </div>
      {deleting && (
        <div role="alertdialog" aria-label="Delete this draft" className="grid gap-2 rounded-md border border-red-300 p-3 text-sm dark:border-red-800">
          <p>Delete “{campaign.name}”? This cannot be undone.</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void remove()} className="min-h-11 rounded-lg bg-red-700 px-4 font-semibold text-white disabled:opacity-50">
              {busy ? 'Deleting…' : 'Yes, delete it'}
            </button>
            <button type="button" disabled={busy} onClick={() => setDeleting(false)} className="min-h-11 px-3 font-medium underline">Keep it</button>
          </div>
        </div>
      )}
      {confirmRevise && (
        <div role="alertdialog" aria-label="Edit an approved campaign" className="grid gap-2 rounded-md border border-amber-300 p-3 text-sm dark:border-amber-700">
          <p>This turns “{campaign.name}” back into a draft. It cancels any schedule. It needs a new approval before it can post.</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => act(() => api.reviseCampaign(id), lifecycleErrorText)} className={primary}>
              {busy ? 'Working…' : 'Yes, make it a draft'}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirmRevise(false)} className="min-h-11 px-3 font-medium underline">Keep it approved</button>
          </div>
        </div>
      )}
      {campaign.status === 'pending_approval' && !decider && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">A marketing manager or admin has to approve this.</p>
      )}

      {rejecting && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => api.rejectCampaign(id, reason.trim()));
          }}
          className="grid gap-2"
        >
          <label className="grid gap-1 text-sm">
            Why is it rejected?
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className={`${input} py-2`} required autoFocus />
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={busy || !reason.trim()} className={secondary}>Reject campaign</button>
            <button type="button" onClick={() => setRejecting(false)} className="min-h-11 px-3 font-medium underline">Cancel</button>
          </div>
        </form>
      )}

      {actions.includes('post') && (
        <Schedule campaign={campaign} onChanged={() => { void api.campaign(id).then(setCampaign).catch(() => undefined); onChanged(); }} />
      )}

      {actions.includes('post') && (
        <PostNow
          campaign={campaign}
          onDone={(c) => {
            if (c) setCampaign(c);
            onChanged();
          }}
        />
      )}
      <History id={id} refresh={campaign.status} />
    </article>
  );
}

export default function Campaigns() {
  const api = useApi();
  const [list, setList] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** ?id=<campaign id> opens a campaign, ?view=new the new-campaign form. Both survive reload and Back. */
  const [selected] = useQueryParam('id');
  const [view, , urlReady] = useQueryParam('view');
  const [notice, setNotice] = useState<string | undefined>();
  /** The Reel builder links here with ?reel=<render id> to start a Reel campaign. */
  const [reelRaw] = useQueryParam('reel');
  const reelParam = reelRaw && isRenderId(reelRaw) ? reelRaw : undefined;
  const { account } = useAuth();
  const canCreate = canCreateCampaign(account);
  const creating = view === 'new' && canCreate && !selected;
  const slow = useSlow(loading);
  const openList = () => setParams({ id: null, view: null, reel: null }, 'push');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setList((await api.campaigns('limit=50')).data);
    } catch (e) {
      setError(msg(e, 'Could not load campaigns.'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (urlReady && reelParam && canCreate && !view && !selected) setParams({ view: 'new' }, 'replace');
  }, [urlReady, reelParam, canCreate, view, selected]);

  const showRight = creating || selected;

  // Two panes only from lg: at md the side menu leaves the detail pane under 200px wide.
  return (
    <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section aria-label="Campaigns" className={`shrink-0 border-neutral-200 p-4 lg:w-80 lg:border-r dark:border-neutral-800 ${showRight ? 'hidden lg:block' : ''}`}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">Campaigns</h1>
          {canCreate && <button type="button" onClick={() => setParams({ view: 'new', id: null, reel: null }, 'push')} className={`${primary} whitespace-nowrap`}>New campaign</button>}
        </div>
        {error ? (
          <Wait active={false} message="" error={error} onRetry={() => void load()} scroll={false} className="mb-2" />
        ) : (
          <>
            <p aria-live="polite" className="mb-2 text-sm text-neutral-600 dark:text-neutral-400">{loading ? 'Loading…' : `${list.length} campaign${list.length === 1 ? '' : 's'}`}</p>
            <Wait active={loading && slow} message="Loading campaigns" usually="This is taking longer than usual." scroll={false} className="mb-2" />
          </>
        )}
        <ul className="grid gap-2">
          {list.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => { setNotice(undefined); setParams({ id: c.id, view: null, reel: null }, 'push'); }}
                aria-current={selected === c.id ? 'true' : undefined}
                className={`grid min-h-14 w-full gap-1 rounded-lg border p-3 text-left ${selected === c.id ? 'border-brand' : 'border-neutral-200 dark:border-neutral-800'}`}
              >
                <span className="truncate font-medium">{c.name}</span>
                <span className="flex items-center gap-2 text-xs text-neutral-500"><StatusBadge status={c.status} /> {formatWhen(c.created_at)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {showRight && (
        <section aria-label={creating ? 'New campaign' : 'Campaign'} className="min-w-0 flex-1 overflow-y-auto p-4">
          <button type="button" onClick={openList} className="mb-3 min-h-11 font-medium underline lg:hidden">← All campaigns</button>
          {creating ? (
            <NewCampaign
              initialReelId={reelParam}
              onCancel={openList}
              onCreated={(c, warning) => {
                setNotice(warning);
                setParams({ id: c.id, view: null, reel: null }, 'push');
                void load();
              }}
            />
          ) : (
            selected && <CampaignDetail
              key={selected}
              id={selected}
              notice={notice}
              onChanged={() => void load()}
              onDeleted={() => { setParams({ id: null, view: null }, 'replace'); void load(); }}
              onDuplicated={(newId, n) => { setNotice(n); setParams({ id: newId, view: null }, 'push'); void load(); }}
            />
          )}
        </section>
      )}
    </main>
  );
}
