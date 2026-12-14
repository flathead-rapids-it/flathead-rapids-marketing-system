'use client';

import { useEffect, useState } from 'react';
import { Alert, BusyButton, primary } from '../ui';
import Wait from '../Wait';
import { returnHref } from '../../lib/reel-draft';
import { objErrorText, type Objective } from '../../lib/objectives';
import { useObjApi } from './useObjApi';

/** "Post this Reel" with no objective chosen yet: pick one, and this makes a Reel post in it with this Reel attached. */
export default function ReelToObjective({ reelId, onClose, onDone }: { reelId: string; onClose: () => void; onDone: (href: string) => void }) {
  const api = useObjApi();
  const [list, setList] = useState<Objective[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.list('limit=50').then((r) => live && setList(r.data.filter((o) => o.status === 'draft' || o.status === 'active' || o.status === 'paused'))).catch((e) => live && (setList([]), setError(objErrorText(e, 'Could not load the objectives.'))));
    return () => { live = false; };
  }, [api]);

  async function pick(o: Objective) {
    setBusy(o.id);
    setError(null);
    try {
      // The caption and channels are filled in on the post's own screen.
      const item = await api.createItem(o.id, { kind: 'reel', channels: ['facebook', 'instagram'], caption: '' });
      try {
        await api.setReel(o.id, item.id, reelId);
      } catch (e) {
        // Do not leave an empty post behind in the objective. Best effort: if this fails too, the first error still shows.
        await api.deleteItem(o.id, item.id).catch(() => undefined);
        throw e;
      }
      onDone(returnHref({ campaign: o.id, post: item.id, objective: true }));
    } catch (e) {
      setError(objErrorText(e, 'Could not add the Reel to the objective.'));
      setBusy(null);
    }
  }

  return (
    <section aria-label="Choose an objective" className="grid gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <h3 className="font-semibold">Which objective is this Reel for?</h3>
      <Wait active={!list} message="Loading your objectives" scroll={false} />
      {list?.length === 0 && !error && <p className="text-sm text-neutral-600 dark:text-neutral-400">There is no open objective yet. Make one on the Objectives page first.</p>}
      <ul className="grid gap-2">
        {list?.map((o) => (
          <li key={o.id}>
            <BusyButton variant="secondary" busy={busy === o.id} busyLabel="Adding…" disabled={busy !== null} onClick={() => void pick(o)} className="w-full justify-start text-left">{o.name}</BusyButton>
          </li>
        ))}
      </ul>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <a href="/objectives/?new=1" className={`${primary} grid place-items-center`}>New objective</a>
        <button type="button" onClick={onClose} className="min-h-11 px-3 font-medium underline">Cancel</button>
      </div>
    </section>
  );
}
