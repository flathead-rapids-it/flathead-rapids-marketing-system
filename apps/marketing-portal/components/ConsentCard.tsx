'use client';

import { useEffect, useState } from 'react';
import type { ConsentLink, ConsentRecord, createApi } from '../lib/api';
import { consentSummary } from '../lib/tags';

type Api = ReturnType<typeof createApi>;

/**
 * What consent is on file for the players linked to this photo. It shows counts, not names (children).
 * If the consent service cannot be reached, or the person may not read it, the card is not drawn at all.
 * It is a hint for staff. It does not stop anything.
 */
export default function ConsentCard({ assetId, api }: { assetId: string; api: Api }) {
  const [state, setState] = useState<{ links: ConsentLink[]; records: Record<string, ConsentRecord | undefined> } | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const { data: links } = await api.assetConsentLinks(assetId);
        const ids = [...new Set(links.map((l) => l.consent_id).filter((x): x is string => !!x))].slice(0, 20);
        const records: Record<string, ConsentRecord | undefined> = {};
        await Promise.all(ids.map((id) => api.consentRecord(id).then((r) => void (records[id] = r)).catch(() => undefined)));
        if (live) setState({ links, records });
      } catch {
        if (live) setState(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [api, assetId]);

  if (!state) return null;
  const s = consentSummary(state.links, state.records);
  const bad = s.counts.denied + s.counts.expired + s.counts.none > 0;
  return (
    <section aria-label="Consent" className={`grid gap-1 rounded-lg border p-3 text-sm ${bad && s.linked > 0 ? 'border-amber-600 bg-amber-50 dark:bg-amber-950' : 'border-neutral-300 dark:border-neutral-700'}`}>
      <h3 className="font-medium">Consent</h3>
      <p>{s.headline}</p>
      {s.linked > 0 && (
        <p className="text-neutral-600 dark:text-neutral-400">
          Valid {s.counts.granted} · Expired {s.counts.expired} · Declined {s.counts.denied} · None on file {s.counts.none}
          {s.soonestExpiry ? ` · Next expiry ${new Date(s.soonestExpiry).toLocaleDateString(undefined, { dateStyle: 'medium' })}` : ''}
        </p>
      )}
    </section>
  );
}
