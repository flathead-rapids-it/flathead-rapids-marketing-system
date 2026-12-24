/**
 * Where the Creatives pages get their data. ONE switch, shared with the Ads pages: NEXT_PUBLIC_ADS_API=live (USE_LIVE_ROUTES = ADS_LIVE).
 *   false (now): fixtures in memory, with a pretend render that finishes after a second or two.
 *   true: the Asset Studio routes of slice V1 (/studio/v1/creatives...), through the signed-in API client.
 * Set it in the build that applies V1 (migration 017, grants, Lambda deploy) and the ads plan routes. Nothing else in this folder changes.
 */
import type { Api } from '../../lib/api';
import { ADS_LIVE } from '../../lib/ads-api';
import { CONTRACT_MASTERS, CONTRACT_URL, CONTRACT_VARIANTS } from './fixtures';
import type { Check, Focal, Master, Variant, VariantFiles } from './model';
import { slotInfo } from './slots';

/** Same build switch as the Ads pages (NEXT_PUBLIC_ADS_API=live), so Ads and Creatives can never read different worlds. */
export const USE_LIVE_ROUTES = ADS_LIVE;

/** True when a source is not of the world the Ads pages use. Callers show a visible "sample data" state and do not trust the rows. */
export const modeMismatch = (source: Pick<CreativesSource, 'mode'>, adsLive: boolean = ADS_LIVE): boolean => (source.mode === 'live') !== adsLive;

export type PreviewMusic = { url: string | null; title: string } | null;
export type Detail = { master: Master; variants: Variant[] };

export interface CreativesSource {
  mode: 'fixtures' | 'live';
  list(): Promise<Master[]>;
  /** null = not found (the page shows the Not found screen). */
  get(id: string): Promise<Detail | null>;
  saveFocal(id: string, focal: Focal): Promise<Master>;
  /** Asks for one row per slot id. Safe to repeat: asking again re-checks or re-makes. */
  make(id: string, slotIds: string[]): Promise<Variant[]>;
  files(id: string, variantId: string): Promise<VariantFiles>;
  /** The Reel's own music, for the one preview. null when the master has none. */
  music(master: Master): Promise<PreviewMusic>;
}

// ---- fixtures ---------------------------------------------------------------------------------------

const ck = (id: string, ok: boolean, message: string, level: Check['level'] = 'error'): Check => ({ id, rule: id, level, ok, tag: 'V', message });

/** Portal-only rows that show every check state. Not part of the contract file. */
const EXTRA_VARIANTS: Variant[] = [
  {
    ...CONTRACT_VARIANTS.valid,
    id: '7a000000-0000-4000-8000-0000000000e1',
    slot_id: 'amazon.dsp_olv.video_16x9',
    spec_hash: '7c1f9e02a4b85d36',
    status: 'invalid',
    width: 1920,
    height: 1080,
    size_bytes: 9_000_000,
    checks: [
      ck('ratio', true, '16:9 matches'),
      ck('bitrate', false, 'Video is 1,938 kb/s, Amazon needs at least 4,000 kb/s'),
      ck('audio', false, 'There is no audio, Amazon asks for 192 kb/s'),
      ck('no_edit_list', false, 'The file has an edit list. It can delay video against audio', 'warn'),
      ck('duration', true, '30 s is inside 6 to 120 s'),
    ],
  },
  {
    ...CONTRACT_VARIANTS.valid,
    id: '7a000000-0000-4000-8000-0000000000e2',
    slot_id: 'meta.ig_stories.video',
    spec_hash: 'f1362527f5b2f8ab',
    checks: [
      ck('ratio', true, '9:16 matches'),
      ck('duration', true, '30 s is inside the limit'),
      ck('audio_absent', true, 'The ad file has no sound'),
      ck('no_edit_list', false, 'The file has an edit list. Meta has not rejected one so far', 'warn'),
    ],
  },
];

const MUSIC: PreviewMusic = { url: 'https://signed.example/music/spring-beat-preview.mp3', title: 'Spring Beat (Meta catalog preview)' };
const FIXTURE_RENDER_MS = 1800;

/** Fixture world. One per page load; edits live until the tab closes. */
export function createFixtureSource(now: () => number = Date.now): CreativesSource {
  const masters = new Map<string, Master>(Object.values(CONTRACT_MASTERS).map((m) => [m.id, structuredClone(m)]));
  const rows = new Map<string, Variant>([...Object.values(CONTRACT_VARIANTS), ...EXTRA_VARIANTS].map((v) => [v.id, structuredClone(v)]));
  const readyAt = new Map<string, number>();
  let n = 0;
  const born = now();
  for (const v of rows.values()) if (v.status === 'rendering') readyAt.set(v.id, born + FIXTURE_RENDER_MS);

  /** Rows whose pretend render is over become valid (or valid_unverified when the slot's rules are unverified). */
  function settle() {
    for (const [id, at] of readyAt) {
      if (at > now()) continue;
      const v = rows.get(id);
      readyAt.delete(id);
      if (!v) continue;
      const s = slotInfo(v.slot_id);
      const unverified = !!s?.unverified;
      Object.assign(v, {
        status: unverified ? 'valid_unverified' : 'valid',
        profile: 'silent',
        width: s?.w ?? null,
        height: s?.h ?? null,
        duration_ms: s?.kind === 'video' ? 30000 : null,
        size_bytes: s?.kind === 'video' ? 12_000_000 : 400_000,
        storage_key: `creatives/${v.master_id}/v${v.media_version}/${v.slot_id}.${s?.kind === 'video' ? 'mp4' : 'jpg'}`,
        checks: [ck('ratio', true, `${s?.ratio[0]}:${s?.ratio[1]} matches`), ck('bytes', true, 'File size is inside the limit')],
        updated_at: new Date(now()).toISOString(),
      } satisfies Partial<Variant>);
    }
  }
  const of = (mid: string) => [...rows.values()].filter((v) => v.master_id === mid);

  return {
    mode: 'fixtures',
    async list() {
      return [...masters.values()].map((m) => structuredClone(m));
    },
    async get(id) {
      settle();
      const master = masters.get(id);
      return master ? { master: structuredClone(master), variants: structuredClone(of(id)) } : null;
    },
    async saveFocal(id, focal) {
      const m = masters.get(id);
      if (!m) throw new Error('Creative not found');
      m.focal = focal;
      m.media_version += 1;
      m.consent_state = 'unknown';
      for (const v of of(id)) if (!v.stale_reason) v.stale_reason = 'media_changed';
      return structuredClone(m);
    },
    async make(id, slotIds) {
      const m = masters.get(id);
      if (!m) throw new Error('Creative not found');
      const out: Variant[] = [];
      slotIds.forEach((slot, i) => {
        const cur = of(id).find((v) => v.slot_id === slot && !v.stale_reason && v.media_version === m.media_version);
        const blocked = m.consent_state !== 'clear';
        const base: Variant = cur ?? {
          ...CONTRACT_VARIANTS.rendering, id: `fx-${++n}`, master_id: id, slot_id: slot, media_version: m.media_version, copy_version: m.copy_version,
          spec_hash: CONTRACT_VARIANTS.rendering.spec_hash, created_at: new Date(now()).toISOString(),
        };
        Object.assign(base, blocked ? { status: 'blocked', blocked_reason: m.consent_state === 'blocked' ? 'consent_blocked' : 'consent_unknown', checks: [] } : { status: 'rendering', blocked_reason: null, stale_reason: null });
        base.updated_at = new Date(now()).toISOString();
        rows.set(base.id, base);
        if (!blocked) readyAt.set(base.id, now() + FIXTURE_RENDER_MS + i * 300);
        out.push(structuredClone(base));
      });
      return out;
    },
    async files(_id, variantId) {
      const v = rows.get(variantId);
      return v?.storage_key ? { url: CONTRACT_URL.url?.replace(/[^/]+$/, `${variantId}.mp4`) ?? null, poster_url: null } : { url: null, poster_url: null };
    },
    async music(master) {
      return master.source?.kind === 'reel' ? MUSIC : null;
    },
  };
}

// ---- live (V1 routes) ----------------------------------------------------------------------------------

const BASE = '/studio/v1/creatives';
type Req = Api['request'];

/** Not exercised against a database yet (V1 is not applied). Shapes follow the OpenAPI in services/06-asset-studio. */
export function createLiveSource(api: Pick<Api, 'request' | 'reel' | 'audioTrack'>): CreativesSource {
  const call = api.request as Req;
  const q = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
  return {
    mode: 'live',
    list: async () => (await call<{ data: Master[] }>('GET', BASE)).data,
    async get(id) {
      try {
        return (await call<{ data: Detail }>('GET', q(id))).data;
      } catch (e) {
        if ((e as { status?: number }).status === 404) return null;
        throw e;
      }
    },
    saveFocal: async (id, focal) => (await call<{ data: Master }>('PATCH', q(id), { focal })).data,
    make: async (id, slotIds) => (await call<{ data: Variant[] }>('POST', `${q(id)}/variants`, { slot_ids: slotIds })).data,
    async files(id, variantId) {
      const r = (await call<{ data: VariantFiles }>('GET', `${q(id)}/variants/${encodeURIComponent(variantId)}`)).data;
      return { url: r.url ?? null, poster_url: r.poster_url ?? null };
    },
    async music(master) {
      const rid = master.source?.reel_render_id;
      if (!rid) return null;
      try {
        const spec = (await api.reel(rid)).data as { audio_id?: string | null; spec?: { beat?: { plan?: { audio?: { audio_id?: string } } } } };
        const audioId = spec.audio_id ?? spec.spec?.beat?.plan?.audio?.audio_id;
        if (!audioId) return null;
        const t = (await api.audioTrack(audioId)) as { title?: string; artist?: string; preview_url?: string | null };
        return { url: t.preview_url ?? null, title: [t.title, t.artist].filter(Boolean).join(' by ') || 'The Reel’s music' };
      } catch {
        return null;
      }
    },
  };
}

export const sourceFor = (api: Pick<Api, 'request' | 'reel' | 'audioTrack'>, live: boolean = USE_LIVE_ROUTES): CreativesSource => (live ? createLiveSource(api) : createFixtureSource());
