// Re-open a finished Reel's plan in the maker (/reels/new/?from=<render id>). Pure: reads the saved spec, no network.
import type { ReelRender } from './api';
import { msToPos, posToMs, type BeatClip } from './beat-grid';
import { parseFramesMove, type FramesMove } from './reel-frames';
import type { Crop, Motion } from './reels';
import { readOverlays, type Overlay } from './reel-overlays';
import { readLook, readPhotoLooks, type LookName, type PhotoLooks } from './reel-look';

export type Reopen = {
  /** Photo variant ids in play order. */
  variantIds: string[];
  crops: Record<string, Crop>;
  audioId: string | null;
  /** Beat plan: the cuts as editable clips. Null for a plain (seconds per photo) Reel. */
  clips: BeatClip[] | null;
  /** Plain Reel: ms per photo. */
  photoMs: number[] | null;
  motion: Motion;
  fadeMs: number;
  /** Each photo's own zoom/pan move, by photo (variant) id. */
  frames: Record<string, FramesMove>;
  /** Stamps, text, logos and frames of the finished Reel (spec.overlays). */
  overlays: Overlay[];
  /** The colour look of the finished Reel and a look per photo (spec.look, spec.looks). */
  look: LookName;
  looks: PhotoLooks;
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isCrop = (c: unknown): c is Crop => isObj(c) && ['x', 'y', 'w', 'h'].every((k) => typeof c[k] === 'number');

function motionOf(m: unknown): Motion {
  if (!isObj(m)) return 'zoom_in';
  if (m.type === 'pan') return 'pan';
  if (m.type === 'zoom_in') return typeof m.from === 'number' && typeof m.to === 'number' && m.from > m.to ? 'zoom_out' : 'zoom_in';
  return 'still';
}

/**
 * A cut made freely lies between beats; the plan keeps whole beats but exact frames. Put such cuts back at their time.
 * A cut within 20 ms of a beat stays on the beat. Needs the beat grid saved with the request; without it the clips stay as they are.
 */
function freeClips(clips: BeatClip[], cl: Record<string, unknown>[], beat: Record<string, unknown> | null, audio: Record<string, unknown> | null): BeatClip[] {
  const req = beat && isObj(beat.request) ? beat.request : null;
  const grid = req && isObj(req.grid) ? req.grid : null;
  const bm = grid && Array.isArray(grid.beats_ms) ? (grid.beats_ms as unknown[]).map(Number) : null;
  const off = audio && typeof audio.offset_ms === 'number' ? audio.offset_ms : 0;
  if (!bm || bm.length < 2 || bm.some((n) => !Number.isFinite(n)) || cl.some((c) => typeof c.start_ms !== 'number' || typeof c.end_ms !== 'number')) return clips;
  const pos = (ms: number) => {
    const p = msToPos(ms + off, bm);
    const near = Math.round(p);
    return Math.abs(posToMs(near, bm) - (ms + off)) <= 20 ? near : p;
  };
  const starts = clips.map((c, i) => (i === 0 ? c.startBeat : pos(cl[i].start_ms as number)));
  return clips.map((c, i) => {
    const end = i + 1 < clips.length ? starts[i + 1] : pos(cl[i].end_ms as number);
    const len = end - starts[i];
    return len > 1e-3 ? { ...c, startBeat: starts[i], lenBeats: len } : c;
  });
}

/** Null when the Reel is not a photo slideshow or its plan cannot be read. `variantId` of a crop must be one of the photos. */
export function parseReopen(r: Pick<ReelRender, 'kind' | 'spec'>): Reopen | null {
  if (r.kind !== 'slideshow' || !isObj(r.spec)) return null;
  const spec = r.spec;
  const rawCrops: Record<string, unknown> = isObj(spec.crops) ? spec.crops : {};
  const pickCrops = (ids: string[]) => Object.fromEntries(Object.entries(rawCrops).filter(([k, c]) => ids.includes(k) && isCrop(c)).map(([k, c]) => [k, c as Crop]));

  const beat = isObj(spec.beat) ? spec.beat : null;
  const plan = beat && isObj(beat.plan) ? beat.plan : null;
  if (plan && Array.isArray(plan.clips)) {
    const cl = plan.clips.filter(isObj);
    const ids = cl.map((c) => c.photo_id).filter((x): x is string => typeof x === 'string');
    if (!ids.length || ids.length !== cl.length) return null;
    let clips: BeatClip[] = cl.map((c) => ({ photoId: c.photo_id as string, startBeat: Number(c.start_beat_idx), lenBeats: Number(c.length_beats) }));
    if (clips.some((c) => !Number.isFinite(c.startBeat) || !Number.isFinite(c.lenBeats) || c.lenBeats < 1)) return null;
    const audio = isObj(plan.audio) ? plan.audio : null;
    clips = freeClips(clips, cl, beat, audio);
    const second = cl[1] && isObj(cl[1].transition_in) ? cl[1].transition_in : null;
    const frames: Record<string, FramesMove> = {};
    for (const c of cl) {
      const m = isObj(c.motion) && c.motion.type === 'frames' ? parseFramesMove(c.motion) : null;
      if (m) frames[c.photo_id as string] = m;
    }
    const wide = cl.find((c) => !(isObj(c.motion) && c.motion.type === 'frames'));
    return {
      variantIds: ids,
      crops: pickCrops(ids),
      audioId: audio && typeof audio.audio_id === 'string' ? audio.audio_id : null,
      clips,
      photoMs: null,
      motion: wide ? motionOf(wide.motion) : 'zoom_in',
      frames,
      overlays: readOverlays(spec.overlays),
      look: readLook(spec.look),
      looks: readPhotoLooks(spec.looks, ids),
      fadeMs: second && second.type === 'fade' && typeof second.ms === 'number' ? Math.round(second.ms) : 0,
    };
  }
  const photos = Array.isArray(spec.photos) ? spec.photos.filter(isObj) : [];
  const ids = photos.map((p) => p.variant_id).filter((x): x is string => typeof x === 'string');
  if (!ids.length || ids.length !== photos.length) return null;
  const motion = spec.motion === 'still' || spec.motion === 'zoom_out' || spec.motion === 'pan' ? spec.motion : 'zoom_in';
  const rawFrames: Record<string, unknown> = isObj(spec.frames) ? spec.frames : {};
  const frames: Record<string, FramesMove> = {};
  for (const [k, v] of Object.entries(rawFrames)) {
    const m = ids.includes(k) ? parseFramesMove(v) : null;
    if (m) frames[k] = m;
  }
  return {
    variantIds: ids,
    crops: pickCrops(ids),
    frames,
    overlays: readOverlays(spec.overlays),
    look: readLook(spec.look),
    looks: readPhotoLooks(spec.looks, ids),
    audioId: null,
    clips: null,
    photoMs: photos.map((p) => Number(p.ms)),
    motion,
    fadeMs: typeof spec.fade_ms === 'number' ? spec.fade_ms : 0,
  };
}

/** Asset id from a variant's storage key `variants/<asset id>/<preset>.jpg`, or null. */
export function assetIdFromKey(key: string | undefined | null): string | null {
  const m = /^variants\/([0-9a-f-]{36})\/[a-z_]+\.jpg$/.exec(key ?? '');
  return m ? m[1] : null;
}
