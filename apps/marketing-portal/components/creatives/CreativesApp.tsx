'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useApi } from '../Shell';
import { setParams, shortId } from '../../lib/deeplink';
import { revealSection } from '../../lib/scroll';
import CopyLink from '../CopyLink';
import NotFound from '../NotFound';
import PageShell from '../PageShell';
import Wait from '../Wait';
import { BusyButton, msg, secondary } from '../ui';
import { useQueryParam } from '../useQueryParam';
import CreativeSlotsChecklist, { approvalGate } from './CreativeSlotsChecklist';
import MasterView from './MasterView';
import {
  anyBusy, buildCards, parseNeeded, filterCards, groupByChannel, isBusy, parseChannel, parseFlag, parseStatus, parseTab, slotsForKind, slotsToMake, STATUS_FILTERS, TABS,
  type Master, type Variant,
} from './model';
import { ChipRow, CopyChip, FilterChip, card as box, muted } from './parts';
import SlotCard from './SlotCard';
import SlotDetail from './SlotDetail';
import { CHANNELS, channelLabel, slotInfo } from './slots';
import { sourceFor, type CreativesSource, type PreviewMusic } from './source';

const POLL_MS = (s: CreativesSource) => (s.mode === 'fixtures' ? 600 : 3000);
const grid = 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4';

type Loaded = { state: 'loading' } | { state: 'notfound' } | { state: 'error'; message: string } | { state: 'ready'; master: Master; variants: Variant[] };

/** Loads one creative and keeps it fresh while any size is being made. */
function useCreative(source: CreativesSource, id: string) {
  const [data, setData] = useState<Loaded>({ state: 'loading' });
  const reload = useCallback(async () => {
    try {
      const d = await source.get(id);
      setData(d ? { state: 'ready', master: d.master, variants: d.variants } : { state: 'notfound' });
    } catch (e) {
      setData((cur) => (cur.state === 'ready' ? cur : { state: 'error', message: msg(e, 'Could not load this creative.') }));
    }
  }, [source, id]);
  useEffect(() => {
    setData({ state: 'loading' });
    void reload();
  }, [reload]);
  const busy = data.state === 'ready' && anyBusy(data.variants);
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => void reload(), POLL_MS(source));
    return () => clearTimeout(t);
  }, [busy, data, reload, source]);
  return { data, reload, setData };
}

export default function CreativesApp() {
  const api = useApi();
  const source = useMemo(() => sourceFor(api), [api]);
  const [id, , ready] = useQueryParam('id');
  if (!ready) return <PageShell aria-busy="true"><h1 className="text-xl font-semibold">Creatives</h1></PageShell>;
  return id ? <Detail source={source} id={id} /> : <List source={source} />;
}

function Banner({ source }: { source: CreativesSource }) {
  if (source.mode !== 'fixtures') return null;
  return <p role="note" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">Sample data. Nothing here is saved to the server yet.</p>;
}

function List({ source }: { source: CreativesSource }) {
  const [rows, setRows] = useState<Master[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    source.list().then(setRows, (e) => setError(msg(e, 'Could not load the creatives.')));
  }, [source]);
  useEffect(load, [load]);
  return (
    <PageShell>
      <h1 className="text-xl font-semibold">Creatives</h1>
      <Banner source={source} />
      {error && <Wait active={false} message="" error={error} onRetry={load} />}
      {!rows && !error && <Wait active message="Loading the creatives" />}
      {rows && rows.length === 0 && <p className={muted}>No creatives yet.</p>}
      {rows && rows.length > 0 && (
        <ul className={grid}>
          {rows.map((m) => (
            <li key={m.id} className={`${box} grid content-start gap-2 p-3`}>
              <h2 className="font-semibold [overflow-wrap:anywhere]">{m.name}</h2>
              <p className={`text-sm ${muted}`}>{m.kind === 'video' ? 'Video' : m.kind === 'image' ? 'Photo' : 'Carousel'}, updated {m.updated_at.slice(0, 10)}</p>
              <CopyChip label="Master" text={`${shortId(m.id)} v${m.media_version}.${m.copy_version}`} copy={`${m.id} v${m.media_version}.${m.copy_version}`} />
              <Link href={`/creatives/?id=${encodeURIComponent(m.id)}`} className="inline-flex min-h-11 w-fit items-center rounded-lg bg-brand px-4 font-semibold text-white">Open</Link>
            </li>
          ))}
        </ul>
      )}
    </PageShell>
  );
}

function Detail({ source, id }: { source: CreativesSource; id: string }) {
  const { data, reload, setData } = useCreative(source, id);
  const [tabP] = useQueryParam('tab');
  const [slotP] = useQueryParam('slot');
  const [channelP] = useQueryParam('channel');
  const [statusP] = useQueryParam('status');
  const [safeP] = useQueryParam('safe');
  const [checkP] = useQueryParam('check');
  const [needP] = useQueryParam('need');
  const [requesting, setRequesting] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [music, setMusic] = useState<PreviewMusic>(null);
  const asked = useRef(false);
  const prevBusy = useRef<Set<string>>(new Set());

  const master = data.state === 'ready' ? data.master : null;
  const variants = useMemo(() => (data.state === 'ready' ? data.variants : []), [data]);

  useEffect(() => {
    if (!master) return;
    let off = false;
    source.music(master).then((m) => !off && setMusic(m), () => !off && setMusic(null));
    return () => { off = true; };
  }, [source, master?.id, master?.media_version]); // eslint-disable-line react-hooks/exhaustive-deps

  // A size that was being made and now is not: bring it into view, but only after the person asked for it.
  useEffect(() => {
    const now = new Set(variants.filter(isBusy).map((v) => v.slot_id));
    const finished = [...prevBusy.current].filter((s) => !now.has(s));
    prevBusy.current = now;
    if (!asked.current || finished.length === 0) return;
    if (now.size === 0) asked.current = false;
    const el = slotP ? document.getElementById('slot-result') : document.getElementById(`card-${finished[0]}`);
    revealSection(el);
  }, [variants, slotP]);

  async function make(slotIds: string[]) {
    if (!slotIds.length) return;
    setError(null);
    setRequesting(new Set(slotIds));
    asked.current = true;
    try {
      await source.make(id, slotIds);
      await reload();
    } catch (e) {
      asked.current = false;
      setError(msg(e, 'Could not start the ad sizes. Try again.'));
    } finally {
      setRequesting(new Set());
    }
  }

  if (data.state === 'loading') return <PageShell aria-busy="true"><h1 className="text-xl font-semibold">Creative</h1><Wait active message="Loading the creative" /></PageShell>;
  if (data.state === 'notfound') return <PageShell><NotFound what="creative" id={id} backHref="/creatives/" backLabel="Back to Creatives" /></PageShell>;
  if (data.state === 'error') return <PageShell><h1 className="text-xl font-semibold">Creative</h1><Wait active={false} message="" error={data.message} onRetry={() => void reload()} /></PageShell>;

  const m = data.master;
  const tab = parseTab(tabP);
  const channel = parseChannel(channelP);
  const status = parseStatus(statusP);
  const safe = parseFlag(safeP);
  const needed = parseNeeded(needP, m.kind);
  const cards = buildCards(m, variants);
  const inChannel = filterCards(cards, channel, null);
  const shown = filterCards(cards, channel, status);
  const toMake = slotsToMake(inChannel).filter((s) => slotsForKind(m.kind).some((x) => x.id === s));
  const gate = approvalGate(needed, variants, m);
  const working = (slot: string) => requesting.has(slot) || isBusy(cards.find((c) => c.slot.id === slot)?.variant ?? null);
  const making = requesting.size > 0 || anyBusy(variants);
  const staleCount = variants.filter((v) => v.stale_reason).length;
  const toggleNeeded = (slot: string) => setParams({ need: (needed.includes(slot) ? needed.filter((s) => s !== slot) : [...needed, slot]).join(',') || null });
  const detailCard = slotP ? cards.find((c) => c.slot.id === slotP) : null;
  const linkParams = { id: m.id, tab, slot: slotP, channel, status, safe: safe ? '1' : null, check: checkP, need: needP };

  return (
    <PageShell>
      <div className="grid gap-2">
        <Link href="/creatives/" className="inline-flex min-h-11 w-fit items-center underline">← All creatives</Link>
        <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">{m.name}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <CopyChip label="Master" text={`${shortId(m.id)} v${m.media_version}.${m.copy_version}`} copy={`${m.id} v${m.media_version}.${m.copy_version}`} />
          <CopyLink params={linkParams} />
        </div>
      </div>
      <Banner source={source} />

      <div className="flex flex-wrap items-start gap-2">
        <BusyButton busy={making} busyLabel="Making ad sizes…" disabled={toMake.length === 0} onClick={() => void make(toMake)}>
          {toMake.length ? `Make ad sizes (${toMake.length})` : 'Make ad sizes'}
        </BusyButton>
        <div className="grid gap-1">
          <button
            type="button"
            disabled={!gate.ok}
            aria-describedby="approval-why"
            onClick={() => setSent(true)}
            className={`${secondary} disabled:cursor-not-allowed`}
          >
            Send for approval
          </button>
        </div>
      </div>
      <p id="approval-why" className={`text-sm ${muted}`} role="status" aria-live="polite">
        {sent
          ? 'Ready. The approval itself is sent from the ad plan, which is not connected here yet.'
          : gate.ok
            ? 'Every needed size is valid.'
            : needed.length === 0
              ? 'Pick the sizes this ad needs (Needed for approval on a card).'
              : `Off until every needed size is Valid. Not ready: ${gate.missing.map((x) => `${x.label} (${x.status})`).join('; ')}.`}
      </p>
      {toMake.length === 0 && !making && <p className={`text-sm ${muted}`}>Every size {channel ? 'for this channel ' : ''}has a current file. Use Re-make on a card to make one again.</p>}
      <Wait active={making} message="Making the ad sizes" usually={source.mode === 'fixtures' ? 'A few seconds.' : 'Up to a minute each.'} error={error} onRetry={() => setError(null)} />

      <div role="tablist" aria-label="Creative sections" className="flex gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="creative-panel"
            onClick={() => setParams({ tab: t.id === 'slots' ? null : t.id, slot: null, check: null })}
            className={`min-h-11 rounded-lg border px-4 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${tab === t.id ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div id="creative-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="grid min-w-0 gap-4">
        {tab === 'master' && <MasterView key={`${m.id}-${m.media_version}`} master={m} source={source} staleCount={staleCount} onSaved={(nm) => { setData({ state: 'ready', master: nm, variants: variants.map((v) => (v.stale_reason ? v : { ...v, stale_reason: 'media_changed' })) }); void reload(); }} />}

        {tab === 'slots' && slotP && !detailCard && <NotFound what="ad size" id={slotP} backHref={`/creatives/?id=${encodeURIComponent(m.id)}`} backLabel="Back to this creative" />}
        {tab === 'slots' && detailCard && <SlotDetail card={detailCard} master={m} source={source} music={music} safe={safe} focusCheck={checkP} working={working(detailCard.slot.id)} onMake={(s) => void make([s])} />}

        {tab === 'slots' && !slotP && (
          <>
            <section aria-label="Needed for approval" className={`${box} p-3`}>
              <h2 className="mb-2 font-semibold">Needed for approval</h2>
              <CreativeSlotsChecklist required={needed} variants={variants} master={m} hrefFor={(s) => `/creatives/?id=${encodeURIComponent(m.id)}&slot=${encodeURIComponent(s)}`} />
            </section>
            <ChipRow label="Channel">
              <FilterChip on={!channel} onClick={() => setParams({ channel: null })}>All channels</FilterChip>
              {CHANNELS.map((c) => <FilterChip key={c.id} on={channel === c.id} onClick={() => setParams({ channel: c.id })}>{c.label}</FilterChip>)}
            </ChipRow>
            <ChipRow label="Status">
              {STATUS_FILTERS.map((f) => <FilterChip key={f.id} on={(status ?? 'all') === f.id} onClick={() => setParams({ status: f.id === 'all' ? null : f.id })}>{f.label}</FilterChip>)}
            </ChipRow>
            <p role="status" aria-live="polite" className={`text-sm ${muted}`}>{shown.length} of {cards.length} ad sizes shown.</p>
            {shown.length === 0 && (
              <div className={`${box} grid justify-items-start gap-2 p-4`}>
                <p className="font-medium">No ad sizes match these filters.</p>
                <button type="button" onClick={() => setParams({ channel: null, status: null })} className={secondary}>Show all ad sizes</button>
              </div>
            )}
            {groupByChannel(shown).map((g) => (
              <section key={g.channel} aria-labelledby={`h-${g.channel}`} className="grid gap-2">
                <h2 id={`h-${g.channel}`} className="text-lg font-semibold">{channelLabel(g.channel)} <span className={`text-sm font-normal ${muted}`}>({g.cards.length})</span></h2>
                <ul className={grid}>
                  {g.cards.map((c) => (
                    <SlotCard key={c.slot.id} card={c} master={m} needed={needed.includes(c.slot.id)} working={working(c.slot.id)} onOpen={(s) => setParams({ slot: s }, 'push')} onMake={(s) => void make([s])} onNeeded={toggleNeeded} />
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
      </div>
    </PageShell>
  );
}
