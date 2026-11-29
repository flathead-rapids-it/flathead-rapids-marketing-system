'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';
import CropEditor from './CropEditor';
import CropPreview from './CropPreview';
import { ApiError, type Asset, type Variant } from '../lib/api';
import { PRESET_LABEL, PRESET_ORDER, toRect } from '../lib/crop';

const byPreset = (a: Variant, b: Variant) => PRESET_ORDER.indexOf(a.preset) - PRESET_ORDER.indexOf(b.preset);

/** "Create post images" for one photo: one preview per size, each with its crop. */
export default function PostImages({ asset }: { asset: Asset }) {
  const api = useApi();
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const name = asset.title ?? asset.original_name;

  useEffect(() => {
    let live = true;
    api
      .variants(asset.id)
      .then((r) => live && setVariants(r.data.sort(byPreset)))
      .catch((e) => live && (setVariants([]), setError(e instanceof ApiError ? e.message : 'Could not load post images.')));
    return () => {
      live = false;
    };
  }, [api, asset.id]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.autoVariants(asset.id);
      setVariants(r.data.sort(byPreset));
      setEditing(null);
    } catch (e) {
      setError(e instanceof ApiError ? (e.status === 422 ? 'Only photos approved by moderation can be used.' : e.message) : 'Could not create post images.');
    } finally {
      setBusy(false);
    }
  }

  function replace(v: Variant) {
    setVariants((vs) => (vs ?? []).map((x) => (x.id === v.id ? v : x)));
  }

  if (asset.media_type !== 'photo') return null;
  const editVariant = variants?.find((v) => v.id === editing);

  return (
    <section aria-label="Post images" className="grid gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
      <h3 className="text-lg font-semibold">Post images</h3>

      <button type="button" onClick={create} disabled={busy} className="hidden min-h-11 self-start rounded-lg bg-brand px-4 font-semibold text-white disabled:opacity-50 md:block">
        {busy ? 'Creating…' : variants?.length ? 'Create post images again' : 'Create post images'}
      </button>
      <p className="text-sm text-neutral-600 md:hidden dark:text-neutral-400">Creating and cropping post images is best done on desktop.</p>
      {variants?.length ? <p className="hidden text-xs text-neutral-500 md:block">Creating again redoes the automatic crops.</p> : null}

      {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
      {variants === null && <p className="text-sm" aria-live="polite">Loading…</p>}
      {variants?.length === 0 && !error && <p className="text-sm text-neutral-600 dark:text-neutral-400">No post images yet.</p>}

      {asset.view_url && (
        <ul className="grid grid-cols-2 gap-3">
          {variants?.map((v) => (
            <li key={v.id} className="grid content-start gap-1 text-sm">
              <CropPreview url={asset.view_url!} rect={toRect(v)} alt={`${PRESET_LABEL[v.preset]} preview of ${name}`} className="w-full rounded-md" />
              <span className="font-medium">{PRESET_LABEL[v.preset]}</span>
              <span className="text-xs text-neutral-500">
                {v.width}×{v.height} · {v.focus_source === 'manual' ? '✎ Manual crop' : '✦ Auto crop'}
                {v.status !== 'complete' && ` · ${v.status}`}
              </span>
              <button type="button" onClick={() => setEditing(v.id)} className="hidden min-h-11 self-start font-medium text-brand underline md:block">
                Adjust crop
              </button>
            </li>
          ))}
        </ul>
      )}

      {editVariant && asset.view_url && (
        <div className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
          <CropEditor key={editVariant.id} variant={editVariant} imageUrl={asset.view_url} onSaved={replace} onClose={() => setEditing(null)} />
        </div>
      )}
    </section>
  );
}
