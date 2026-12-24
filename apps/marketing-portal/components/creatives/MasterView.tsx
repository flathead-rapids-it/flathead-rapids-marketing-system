'use client';

import { useRef, useState } from 'react';
import { shortId } from '../../lib/deeplink';
import { BusyButton, msg } from '../ui';
import { Alert } from '../ui';
import { sameBox } from './focal';
import FocalEditor from './FocalEditor';
import type { Master } from './model';
import { CopyChip, card as box, muted } from './parts';
import type { Box } from './slots';
import type { CreativesSource } from './source';

const CENTER: Box = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };

const CONSENT: Record<Master['consent_state'], string> = {
  clear: 'Consent is confirmed.',
  unknown: 'Consent is not confirmed yet. New ad sizes stay blocked until it is.',
  blocked: 'Consent is blocked for a person in this creative.',
};

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);

/** The master: the focus box editor, where the picture comes from, the sound rule and the words. */
export default function MasterView({ master, source, onSaved, staleCount }: { master: Master; source: CreativesSource; onSaved: (m: Master) => void; staleCount: number }) {
  const faces = useRef<Box | null>(master.focal?.source === 'faces' ? master.focal.box : null);
  const [draft, setDraft] = useState<Box>(master.focal?.box ?? CENTER);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = !sameBox(draft, master.focal?.box ?? CENTER);
  const ver = `v${master.media_version}.${master.copy_version}`;
  const aspect: [number, number] = master.kind === 'video' ? [9, 16] : [4, 5];
  const words: Array<[string, string[]]> = [
    ['Business name', texts(master.copy.business_name)],
    ['Headlines', texts(master.copy.headlines)],
    ['Long headlines', texts(master.copy.long_headlines)],
    ['Descriptions', texts(master.copy.descriptions)],
    ['Main text', texts(master.copy.primary_texts)],
  ];

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const faceBox = faces.current;
      const m = await source.saveFocal(master.id, { box: draft, source: faceBox && sameBox(draft, faceBox) ? 'faces' : 'manual' });
      onSaved(m);
      setSaved(true);
    } catch (e) {
      setError(msg(e, 'Could not save the focus box. Try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <section aria-label="Focus box" className={`${box} grid min-w-0 content-start gap-3 p-3`}>
        <h2 className="font-semibold">Focus box</h2>
        <p className={`text-sm ${muted}`}>Every ad size keeps this box in view when it crops. Put it around the people.</p>
        <FocalEditor value={draft} onChange={(b) => { setDraft(b); setSaved(false); }} auto={faces.current} aspect={aspect} disabled={saving} />
        <div className="flex flex-wrap items-center gap-2">
          <BusyButton busy={saving} busyLabel="Saving…" disabled={!dirty} onClick={() => void save()}>Save focus box</BusyButton>
          {dirty && <span className={`text-sm ${muted}`}>Saving makes every made ad size out of date.</span>}
        </div>
        <div role="status" aria-live="polite">
          {saved && <p className="text-sm text-green-800 dark:text-green-300">Saved. {staleCount > 0 ? `${staleCount} ad sizes are out of date now. Use Make ad sizes.` : 'No ad size was made yet.'}</p>}
        </div>
        {error && <Alert>{error}</Alert>}
      </section>

      <div className="grid min-w-0 content-start gap-4">
        <section aria-label="About this master" className={`${box} grid gap-3 p-3`}>
          <h2 className="font-semibold">About this master</h2>
          <div className="flex flex-wrap gap-2">
            <CopyChip label="Master" text={`${shortId(master.id)} ${ver}`} copy={`${master.id} ${ver}`} />
            <CopyChip label="Picture version" text={`v${master.media_version}`} />
            <CopyChip label="Words version" text={`v${master.copy_version}`} />
          </div>
          <dl className="grid gap-2 text-sm">
            <div><dt className={muted}>Kind</dt><dd className="font-medium">{master.kind === 'video' ? 'Video (a Reel)' : master.kind === 'image' ? 'Photo' : 'Carousel'}</dd></div>
            <div><dt className={muted}>Sound</dt><dd className="font-medium">{master.audio_policy === 'owned' ? 'Our own track in ad files' : 'Ad files are silent. The preview plays the Reel’s music, tagged not usable in paid ads.'}</dd></div>
            <div><dt className={muted}>Consent</dt><dd className="font-medium">{CONSENT[master.consent_state]}</dd></div>
          </dl>
        </section>
        <section aria-label="Words" className={`${box} grid gap-2 p-3`}>
          <h2 className="font-semibold">Words</h2>
          {words.every(([, v]) => v.length === 0) && <p className={`text-sm ${muted}`}>No words yet.</p>}
          {words.filter(([, v]) => v.length).map(([k, v]) => (
            <div key={k} className="text-sm">
              <p className={muted}>{k}</p>
              <ul className="grid gap-1">{v.map((t) => <li key={t} className="[overflow-wrap:anywhere]">{t} <span className={muted}>({[...t].length})</span></li>)}</ul>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
