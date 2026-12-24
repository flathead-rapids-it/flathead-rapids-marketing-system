// Beat-aware slideshow render (B5). Input: an accepted `reel-plan/1` (see @frys/reel-plan). Output: exact frame arithmetic and ffmpeg arguments.
// Pure: no file, network or ffmpeg access. Design: .review/reels-beat-design.md section 4.2 and 4.3.
//
// Fades are CENTRED on the cut, so the beat lands in the middle of the fade. With cut frame c_i and a fade of f_i frames into clip i:
//   pre_i  = ceil(f_i / 2)   frames of fade before the cut      post_i = f_i - pre_i   frames after it (equal halves when f_i is even)
//   clip i is on screen from c_i - pre_i to c_(i+1) + post_(i+1), so its input length is
//   L_i = (c_(i+1) - c_i) + pre_i + post_(i+1)        (c_0 = 0, pre_0 = 0, c_N = total, post_N = 0)
//   join k starts at offset_k = c_k - pre_k, and the stream before it ends at c_k + post_k = offset_k + f_k, which is what xfade needs.
//   sum(L_i) - sum(f_k) = total, exactly.
// Hard cuts (f = 0) never go through xfade: runs of clips joined by hard cuts are concatenated (frame exact), and xfade only joins the runs.
import type { Ease, Hit, Motion, Plan } from '@frys/reel-plan';
import { BASE, AUDIO_OUT, FPS, MAX_REEL_MS, MAX_PHOTOS, MIN_REEL_MS, NORMALISE, PRESCALE, REEL_CANVAS, SILENCE, TAIL, VIDEO_OUT, seconds, type Canvas } from './reel-args';
import { type HitInput, flashExpr, limitHits, pulseExpr, tauFrames } from './reel-hits';
import { lookFor, withLook } from './reel-looks';
import { overlayInputArgs, overlayParts, type PreparedOverlay } from './reel-overlays';

export const MAX_CLIPS = 48;

export interface BeatClip {
  variant_id: string;
  start_frame: number;
  end_frame: number;
  /** Frames of fade into this clip, centred on start_frame. 0 is a hard cut. Always 0 for the first clip. */
  fade_frames: number;
  motion: Motion;
}
export interface BeatSlideshow { total_frames: number; clips: BeatClip[]; hits: HitInput[] }

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };

/** Reads the parts of a plan the render needs. Refuses a plan with errors or the wrong shape: the caller (a trust boundary) re-runs check() first. */
export function slideshowFromPlan(plan: Plan): Result<BeatSlideshow> {
  if (plan?.schema !== 'reel-plan/1' || plan.kind !== 'slideshow') return { ok: false, message: 'not a slideshow plan' };
  if (plan.errors?.length) return { ok: false, message: `plan has errors: ${plan.errors[0].code}` };
  if (plan.fps !== FPS) return { ok: false, message: `plan is ${plan.fps} fps, the render makes ${FPS}` };
  const clips: BeatClip[] = [];
  for (const c of plan.clips) {
    if (typeof c.photo_id !== 'string') return { ok: false, message: 'a slideshow clip needs a photo_id' };
    // Round, not floor: transition ms came from a whole number of frames, so this is exact.
    clips.push({ variant_id: c.photo_id, start_frame: c.start_frame, end_frame: c.end_frame, fade_frames: c.transition_in.type === 'fade' ? Math.round((c.transition_in.ms * FPS) / 1000) : 0, motion: c.motion });
  }
  const hits: HitInput[] = (plan.hits as Hit[]).map((h) => ({ frame: h.frame, type: h.type, strength: h.strength }));
  const value = { total_frames: plan.total_frames, clips, hits };
  const problem = checkBeatSlideshow(value);
  return problem ? { ok: false, message: problem } : { ok: true, value };
}

/** First problem found, or null. */
export function checkBeatSlideshow(s: BeatSlideshow): string | null {
  const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);
  const n = s.clips.length;
  if (n < 1 || n > MAX_CLIPS) return `a slideshow needs 1 to ${MAX_CLIPS} clips`;
  if (new Set(s.clips.map((c) => c.variant_id)).size > MAX_PHOTOS) return `a slideshow uses at most ${MAX_PHOTOS} photos`;
  if (!isInt(s.total_frames) || s.total_frames < (MIN_REEL_MS * FPS) / 1000 || s.total_frames > (MAX_REEL_MS * FPS) / 1000) return 'total length must be 3 to 90 seconds';
  let at = 0;
  for (const [i, c] of s.clips.entries()) {
    if (![c.start_frame, c.end_frame, c.fade_frames].every(isInt)) return `clip ${i} needs whole frames`;
    if (c.start_frame !== at) return `clip ${i} must start at frame ${at}`;
    if (c.end_frame <= c.start_frame) return `clip ${i} is empty`;
    if (c.fade_frames < 0 || (i === 0 && c.fade_frames !== 0)) return `clip ${i} has a bad fade`;
    at = c.end_frame;
  }
  if (at !== s.total_frames) return 'clips must end at total_frames';
  // Fade k occupies [c_k - pre_k, c_k + post_k]. It must start after frame 0 and end before the next fade starts.
  const tl = beatTimeline(s);
  for (let k = 1; k < n; k++) {
    if (tl.offsets[k] < 0) return `fade into clip ${k} starts before frame 0`;
    const next = k + 1 < n ? tl.offsets[k + 1] : s.total_frames;
    if (tl.offsets[k] + s.clips[k].fade_frames > next) return `fade into clip ${k} runs into the next fade`;
  }
  for (const h of s.hits) {
    if (!isInt(h.frame) || h.frame < 0 || h.frame >= s.total_frames) return 'a hit is outside the Reel';
    if (!(h.strength >= 0 && h.strength <= 1)) return 'hit strength must be 0 to 1';
  }
  return null;
}

export interface BeatTimeline {
  cuts: number[]; // c_i
  pre: number[];
  post: number[];
  /** L_i: frames of picture clip i must have, fade overlaps included. */
  lengths: number[];
  /** Global frame where clip i starts on screen (c_i - pre_i). Join k's xfade offset is offsets[k]. offsets[0] is 0. */
  offsets: number[];
  totalFrames: number;
}

export function beatTimeline(s: BeatSlideshow): BeatTimeline {
  const n = s.clips.length;
  const cuts = s.clips.map((c) => c.start_frame);
  const pre = s.clips.map((c) => Math.ceil(c.fade_frames / 2));
  const post = s.clips.map((c, i) => c.fade_frames - pre[i]);
  const lengths = s.clips.map((_, i) => (i + 1 < n ? cuts[i + 1] : s.total_frames) - cuts[i] + pre[i] + (i + 1 < n ? post[i + 1] : 0));
  return { cuts, pre, post, lengths, offsets: cuts.map((c, i) => c - pre[i]), totalFrames: s.total_frames };
}

/** The photo's zoompan x, y and zoom for clip length `d`. `on` is the output frame (0 to d-1). Pulses are added to the zoom. */
export function clipMotion(m: Motion, d: number, pulses: string): { z: string; x: string; y: string } {
  const last = Math.max(1, d - 1);
  const add = pulses ? `+${pulses}` : '';
  const clampX = (v: string) => `max(0,min(iw-iw/zoom,${v}))`;
  switch (m.type) {
    case 'zoom_in': {
      // The anchor point of the photo stays under the same screen position: window origin = anchor * (1 - 1/zoom). Matches the planner's face-safe check.
      const from = num(m.from);
      return { z: `${from}+${num(m.to - m.from)}*on/${last}${add}`, x: `${num(m.anchor.x)}*(iw-iw/zoom)`, y: `${num(m.anchor.y)}*(ih-ih/zoom)` };
    }
    case 'pan': {
      const cx = `(${num(m.from.x)}+${num(m.to.x - m.from.x)}*on/${last})`;
      const cy = `(${num(m.from.y)}+${num(m.to.y - m.from.y)}*on/${last})`;
      return { z: `${num(m.scale)}${add}`, x: clampX(`${cx}*iw-iw/zoom/2`), y: `max(0,min(ih-ih/zoom,${cy}*ih-ih/zoom/2))` };
    }
    case 'frames': {
      // Same window maths as pan (centre, clamped to the photo); zoom and centre move by the eased progress. Mirrors motionAt.
      const u = easeExpr(m.ease, `on/${last}`);
      const lerp = (a: number, b: number) => `${num(a)}+${num(b - a)}*${u}`;
      return {
        z: `${lerp(m.from.zoom, m.to.zoom)}${add}`,
        x: clampX(`(${lerp(m.from.cx, m.to.cx)})*iw-iw/zoom/2`),
        y: `max(0,min(ih-ih/zoom,(${lerp(m.from.cy, m.to.cy)})*ih-ih/zoom/2))`,
      };
    }
    default:
      return { z: `1${add}`, x: 'iw/2-(iw/zoom/2)', y: 'ih/2-(ih/zoom/2)' };
  }
}
/** ffmpeg text for the eased progress. Mirrors easeAt in @frys/reel-plan. */
function easeExpr(ease: Ease, t: string): string {
  switch (ease) {
    case 'in': return `(${t})*(${t})`;
    case 'out': return `(${t})*(2-(${t}))`;
    case 'in_out': return `(${t})*(${t})*(3-2*(${t}))`;
    default: return `(${t})`;
  }
}
const num = (v: number): string => String(Number(v.toFixed(6)));

export interface BeatOptions {
  /** Photos are scaled this many times larger before zoompan (see PRESCALE in reel-args). */
  prescale?: number;
  /** Frames in one beat (the pulse decays over a quarter of it). Default 15, a beat at 120 BPM. */
  beatFrames?: number;
  /** Overlay PNGs laid over the joined picture. beatSlideshowArgs adds their inputs after the silent track. */
  overlays?: PreparedOverlay[];
  /** The Reel's look, and a look per photo (variant id). Applied to each clip before the join, so overlays keep their colour. */
  look?: string;
  looks?: Record<string, string>;
  /** Picture size. Default 1080x1920. */
  canvas?: Canvas;
}

/** Hits that fall on clip i, in the clip's own frame numbers (its first frame is global frame c_i - pre_i). Hits on a cut frame belong to the incoming clip. */
export function clipHits(s: BeatSlideshow, tl: BeatTimeline, i: number): { hits: HitInput[]; dropped: number } {
  const end = i + 1 < s.clips.length ? s.clips[i + 1].start_frame : s.total_frames;
  const own = s.hits.filter((h) => h.frame >= s.clips[i].start_frame && h.frame < end).map((h) => ({ ...h, frame: h.frame - tl.offsets[i] }));
  const { kept, dropped } = limitHits(own);
  return { hits: kept, dropped };
}

/** One filter chain per clip: prescale, zoompan with motion and pulses, optional flash, normalise. Output label [v<i>]. */
export function clipChain(s: BeatSlideshow, tl: BeatTimeline, i: number, opts: BeatOptions = {}): string {
  const p = opts.prescale ?? PRESCALE;
  const c = opts.canvas ?? REEL_CANVAS;
  const d = tl.lengths[i];
  const tau = tauFrames(opts.beatFrames ?? 15);
  const { hits } = clipHits(s, tl, i);
  const m = clipMotion(s.clips[i].motion, d, pulseExpr(hits, 'on', tau));
  const flash = flashExpr(hits);
  const eq = flash ? `eq=brightness='${flash}':eval=frame,` : '';
  // One still frame per input (no -loop): zoompan makes d frames from it.
  return `[${i}:v]scale=${c.w * p}:${c.h * p}:flags=lanczos,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${d}:s=${c.w}x${c.h}:fps=${FPS},setsar=1,settb=AVTB,${eq}${withLook(lookFor(opts.look, opts.looks, s.clips[i].variant_id), NORMALISE)}[v${i}]`;
}

/** The whole filter graph. Runs of hard cuts are concatenated; fades join the runs with xfade. */
export function beatGraph(s: BeatSlideshow, opts: BeatOptions = {}): string {
  const tl = beatTimeline(s);
  const n = s.clips.length;
  const chains = s.clips.map((_, i) => clipChain(s, tl, i, opts));
  // Runs: a new run starts at every clip that has a fade into it.
  const runs: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || s.clips[i].fade_frames > 0) runs.push([i]);
    else runs[runs.length - 1].push(i);
  }
  const parts = [...chains];
  const label = (r: number) => (runs.length === 1 ? 'xout' : `r${r}`);
  runs.forEach((run, r) => {
    const ins = run.map((i) => `[v${i}]`).join('');
    parts.push(`${ins}concat=n=${run.length}:v=1:a=0[${label(r)}]`);
  });
  let prev = label(0);
  for (let r = 1; r < runs.length; r++) {
    const k = runs[r][0];
    const out = r === runs.length - 1 ? 'xout' : `x${r}`;
    parts.push(`[${prev}][${label(r)}]xfade=transition=fade:duration=${seconds(s.clips[k].fade_frames)}:offset=${seconds(tl.offsets[k])}[${out}]`);
    prev = out;
  }
  // xfade can output 4:4:4, which H.264 High refuses; force 4:2:0 at the end.
  const ov = overlayParts(opts.overlays, 'xout', n + 1); // overlay inputs follow the n photos and the silent track
  parts.push(...ov.parts, `[${ov.out}]format=yuv420p[vout]`);
  return parts.join(';');
}

/** `inputs[i]` is the local file of clip i (a repeated photo repeats its path). */
export function beatSlideshowArgs(s: BeatSlideshow, inputs: string[], output: string, opts: BeatOptions = {}): string[] {
  const dur = seconds(s.total_frames);
  const args = [...BASE];
  for (const f of inputs) args.push('-i', f);
  args.push('-f', 'lavfi', '-t', dur, '-i', SILENCE, ...overlayInputArgs(opts.overlays));
  args.push('-filter_complex', beatGraph(s, opts), '-map', '[vout]', '-map', `${inputs.length}:a`);
  args.push(...VIDEO_OUT, '-r', String(FPS), ...AUDIO_OUT, ...TAIL, '-t', dur, output);
  return args;
}
