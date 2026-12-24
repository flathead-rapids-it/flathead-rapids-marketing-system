'use client';

import { shortId } from '../../lib/deeplink';
import { BusyButton, secondary } from '../ui';
import { facts, hash8, staleText, statusView, type Card, type Master } from './model';
import { CopyChip, FilterChip, StatusChip, VariantChip, card as box, muted } from './parts';

/** The ids of one slot row, each with a copy button: master + version, variant, spec hash (8), slot id. */
export function SlotIds({ master, card }: { master: Pick<Master, 'id' | 'media_version' | 'copy_version'>; card: Card }) {
  const v = card.variant;
  const ver = `v${master.media_version}.${master.copy_version}`;
  return (
    <div className="flex flex-wrap gap-2">
      <CopyChip label="Master" text={`${shortId(master.id)} ${ver}`} copy={`${master.id} ${ver}`} />
      {v && <CopyChip label="Variant" text={shortId(v.id)} copy={v.id} />}
      {v && <CopyChip label="Spec" text={hash8(v.spec_hash)} copy={hash8(v.spec_hash)} />}
      <CopyChip label="Slot" text={card.slot.id} />
    </div>
  );
}

/** A picture-shaped box in the slot's own ratio. No signed link is fetched for the list, so it is a shape, not the picture. */
export function Shape({ w, h, kind }: { w: number; h: number; kind: string }) {
  const tall = h >= w;
  return (
    <div aria-hidden className="grid size-16 shrink-0 place-items-center rounded bg-neutral-100 dark:bg-neutral-900">
      <div className="grid place-items-center rounded-sm border border-neutral-400 text-[10px] text-neutral-500" style={{ aspectRatio: `${w || 1} / ${h || 1}`, [tall ? 'height' : 'width']: '3.25rem', [tall ? 'maxWidth' : 'maxHeight']: '3.25rem' }}>
        {kind === 'video' ? '▶' : kind === 'image' ? '▣' : 'Aa'}
      </div>
    </div>
  );
}

export default function SlotCard({
  card, master, needed, working, onOpen, onMake, onNeeded,
}: {
  card: Card;
  master: Pick<Master, 'id' | 'media_version' | 'copy_version'>;
  needed: boolean;
  /** A make request is in flight or the file is still being made. */
  working: boolean;
  onOpen: (slotId: string) => void;
  onMake: (slotId: string) => void;
  onNeeded: (slotId: string) => void;
}) {
  const { slot, variant, stale } = card;
  const view = statusView(variant);
  const label = variant ? 'Re-make' : 'Make';
  return (
    <li id={`card-${slot.id}`} className={`${box} grid min-w-0 content-start gap-3 p-3 scroll-mt-4 scroll-mb-[calc(var(--tabbar-h,0px)+5rem)]`} data-slot={slot.id}>
      <div className="flex min-w-0 gap-3">
        <Shape w={slot.w} h={slot.h} kind={slot.kind} />
        <div className="grid min-w-0 flex-1 content-start gap-1">
          <h3 className="font-semibold [overflow-wrap:anywhere]">{slot.label}</h3>
          <p className={`text-sm ${muted}`}>{facts(slot, variant)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <VariantChip v={variant} />
            {stale && <StatusChip view={{ label: 'Out of date', icon: '!', tone: 'warn', hint: stale }} />}
          </div>
        </div>
      </div>
      {(stale || view.tone === 'bad') && <p className="text-sm">{stale ? staleText(variant?.stale_reason ?? null) ?? stale : view.hint}</p>}
      <SlotIds master={master} card={card} />
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => onOpen(slot.id)} className={`${secondary} text-sm`} aria-label={`Open ${slot.label}`}>Open</button>
        {slot.kind !== 'text' && (
          <BusyButton variant="secondary" busy={working} busyLabel="Making…" onClick={() => onMake(slot.id)} className="text-sm" aria-label={`${label} ${slot.label}`}>
            {label}
          </BusyButton>
        )}
        <FilterChip on={needed} onClick={() => onNeeded(slot.id)}>{needed ? 'Needed ✓' : 'Needed for approval'}</FilterChip>
      </div>
    </li>
  );
}
