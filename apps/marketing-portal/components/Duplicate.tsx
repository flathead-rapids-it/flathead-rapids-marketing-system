'use client';

import { useState } from 'react';
import { useApi } from './Shell';
import { Alert, msg, secondary } from './ui';
import type { Campaign } from '../lib/api';
import { duplicateCampaign } from '../lib/campaigns';

/** Duplicate button: makes a new draft with the same name (+ copy), caption, channels and images. */
export default function Duplicate({ campaign, onDuplicated }: { campaign: Campaign; onDuplicated: (id: string, notice: string) => void }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const assets = (await api.campaignAssets(campaign.id)).data;
      const r = await duplicateCampaign(
        api,
        campaign,
        assets.map((a) => ({ variantId: a.asset_variant_id, caption: a.caption, channels: a.channels }))
      );
      const notice =
        r.skipped > 0
          ? `Copy made. ${r.skipped} of ${r.added + r.skipped} images were left out because they were hidden or deleted in the Library, or no longer fit. Use Edit to add others.`
          : 'Copy made as a draft.';
      onDuplicated(r.id, notice);
    } catch (e) {
      setError(msg(e, 'Could not make a copy. Try again.'));
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" disabled={busy} onClick={() => void run()} className={secondary}>{busy ? 'Copying…' : 'Duplicate'}</button>
      {error && <div className="basis-full"><Alert>{error}</Alert></div>}
    </>
  );
}
