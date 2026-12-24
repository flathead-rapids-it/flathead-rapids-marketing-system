// Reel render: pure helpers. No file, network or ffmpeg access here, so every line is unit-tested.
// Output spec (Instagram and Facebook Reels): MP4, H.264 High, yuv420p, 1080x1920, 30 fps constant,
// closed GOP of 2 s, AAC-LC stereo 48 kHz, index (moov) first. Every file has an audio track (silent when the
// source has none): Instagram adds its own music at post time.

import type { Ease, Overlay, Plan } from '@frys/reel-plan';
import { clipMotion } from './reel-timeline.js';
import { validateRect } from './crop.js';
import { lookFor, withLook } from './reel-looks.js';
import { overlayInputArgs, overlayParts, videoWithOverlays, type PreparedOverlay } from './reel-overlays.js';

export const WIDTH = 1080;
export const HEIGHT = 1920;
/** The picture size of a render. Every Reel is 1080x1920 unless a creative variant asks for another size (4:5, 1:1, 16:9). */
export interface Canvas { w: number; h: number }
export const REEL_CANVAS: Readonly<Canvas> = Object.freeze({ w: WIDTH, h: HEIGHT });
export const FPS = 30;
export const MIN_REEL_MS = 3_000;
export const MAX_REEL_MS = 90_000;
export const MIN_PHOTOS = 3;
export const MAX_PHOTOS = 12;
export const MIN_PHOTO_MS = 2_000;
export const MAX_PHOTO_MS = 8_000;
export const MAX_FADE_MS = 1_000;
export const DEFAULT_FADE_MS = 500;
export const MIN_CROP_WIDTH = 360;
/** shortcut: a source this big is refused (/tmp holds source and output). Same rule as the playback copy. */
export const MAX_SOURCE_BYTES = 1_500_000_000;
/** The finished file must stay under this (Instagram allows 300 MB). */
export const MAX_OUTPUT_BYTES = 250_000_000;
/** Each photo is scaled this many times larger than the output before zoompan: zoompan rounds to whole pixels, so a larger
 *  source means smaller steps and a smoother move. 2x measured 5 s for a 28 s, 6 photo reel (4x: 11 s). Raise to 4 if the move looks jumpy. */
export const PRESCALE = 2;

export const MOTIONS = ['still', 'zoom_in', 'zoom_out', 'pan'] as const;
export type Motion = (typeof MOTIONS)[number];

/** Per-photo zoom and pan with ease (plan motion type 'frames'), keyed by variant_id. A photo without an entry uses spec.motion. */
export interface FramesMove { from: { cx: number; cy: number; zoom: number }; to: { cx: number; cy: number; zoom: number }; ease: Ease }
const EASES: readonly string[] = ['linear', 'in', 'out', 'in_out'];

export interface Crop { x: number; y: number; w: number; h: number }
/** A checked beat plan (cuts on beats, speed ramps). When present the render uses the beat builders. beat_ms is one beat of the track. */
export interface BeatInfo { plan: Plan; beat_ms: number }
export interface VideoSpec { asset_id: string; start_ms: number; end_ms: number; crop: Crop; beat?: BeatInfo; overlays?: Overlay[]; look?: string }
/** A non-9:16 render (creative variants): the size, and where overlays may sit, as fractions of that size. Set by the creative job only; checkReelRequest never copies it from a browser body. */
export interface CanvasSpec extends Canvas { safe?: { x: number; y: number; w: number; h: number } }
/** crops: variant_id -> crop box in pixels of the upright original (1080:1920 shape). A missing key means the Story variant is used. */
export interface SlideshowSpec { canvas?: CanvasSpec; photos: { variant_id: string; ms: number }[]; motion: Motion; fade_ms: number; beat?: BeatInfo; crops?: Record<string, Crop>; frames?: Record<string, FramesMove>; overlays?: Overlay[]; look?: string; looks?: Record<string, string> }
export type ReelSpec = { kind: 'video'; spec: VideoSpec } | { kind: 'slideshow'; spec: SlideshowSpec };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

/** Frames for a time in ms, rounded to the nearest frame. */
export const msToFrames = (ms: number): number => Math.round((ms * FPS) / 1000);
/** Seconds as ffmpeg text, at most 6 decimals, no trailing zeros. */
export const seconds = (frames: number): string => String(Number((frames / FPS).toFixed(6)));
export const secondsMs = (ms: number): string => String(Number((ms / 1000).toFixed(3)));

export interface Timeline {
  clipFrames: number[]; // length of each photo's clip, including the fade overlap at its end
  fadeFrames: number;
  offsets: number[]; // frame at which join k starts (k = 1 to N-1)
  totalFrames: number;
}

/**
 * Every length is a whole number of frames, so a cut can never land between frames.
 * Clip i is shown for d_i frames. Join k fades for f frames and starts at offset_k = (d_0 + ... + d_(k-1)) - k * f
 * (xfade needs: offset = length of everything so far minus the fade). Total = sum(d) - (N - 1) * f.
 */
export function slideshowTimeline(photoMs: number[], fadeMs: number): Timeline {
  const clipFrames = photoMs.map(msToFrames);
  const fadeFrames = msToFrames(fadeMs);
  const offsets: number[] = [];
  let sum = 0;
  for (let k = 1; k < clipFrames.length; k++) {
    sum += clipFrames[k - 1];
    offsets.push(sum - k * fadeFrames);
  }
  const totalFrames = clipFrames.reduce((a, b) => a + b, 0) - (clipFrames.length - 1) * fadeFrames;
  return { clipFrames, fadeFrames, offsets, totalFrames };
}

export type Checked = { ok: true; value: ReelSpec; durationMs: number } | { ok: false; message: string };
const fail = (message: string): Checked => ({ ok: false, message });

/**
 * Checks `spec.crops` (a trust boundary). Returns the clean map, limited to `keep` ids, undefined when empty, or a message.
 * Only the shape and size are checked here; the bounds need the image size and are checked in the render.
 */
export function checkCrops(raw: any, keep: string[]): { crops?: Record<string, Crop> } | { error: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'crops must be an object of variant ids' };
  const out: Record<string, Crop> = {};
  for (const [id, c] of Object.entries<any>(raw)) {
    if (!UUID.test(id)) return { error: 'crops keys must be photo ids' };
    if (!keep.includes(id)) continue; // not in this Reel: dropped
    const rect = { x: c?.x, y: c?.y, w: c?.w, h: c?.h };
    const problem = validateRect(rect, Infinity, Infinity, WIDTH, HEIGHT);
    if (problem) return { error: `Crop for photo ${id}: ${problem}` };
    out[id] = rect;
  }
  return Object.keys(out).length ? { crops: out } : {};
}

/** Checks spec.frames (a trust boundary): ids from this Reel only, centre 0 to 1, zoom 1 to 3, a known ease. Returns a clean copy. */
export function checkFrames(raw: any, keep: string[]): { frames?: Record<string, FramesMove> } | { error: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'frames must be an object of variant ids' };
  const out: Record<string, FramesMove> = {};
  const box = (f: any): FramesMove['from'] | null => {
    const ok = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
    return ok(f?.cx, 0, 1) && ok(f?.cy, 0, 1) && ok(f?.zoom, 1, 3) ? { cx: f.cx, cy: f.cy, zoom: f.zoom } : null;
  };
  for (const [id, m] of Object.entries<any>(raw)) {
    if (!UUID.test(id)) return { error: 'frames keys must be photo ids' };
    if (!keep.includes(id)) continue; // not in this Reel: dropped
    const from = box(m?.from);
    const to = box(m?.to);
    if (!from || !to || !EASES.includes(m?.ease)) return { error: `Framing for photo ${id}: centre must be 0 to 1, zoom 1 to 3, ease linear, in, out or in_out` };
    out[id] = { from, to, ease: m.ease };
  }
  return Object.keys(out).length ? { frames: out } : {};
}

/** Checks a request body (a trust boundary) and returns a clean copy: only known fields, integers, ranges. */
export function checkReelRequest(body: any): Checked {
  const kind = body?.kind;
  const s = body?.spec;
  if (!s || typeof s !== 'object') return fail('spec is required');
  if (kind === 'video') {
    if (typeof s.asset_id !== 'string' || !UUID.test(s.asset_id)) return fail('asset_id must be a video id');
    if (!isInt(s.start_ms) || !isInt(s.end_ms) || s.start_ms < 0) return fail('start_ms and end_ms must be whole milliseconds');
    const ms = s.end_ms - s.start_ms;
    if (ms < MIN_REEL_MS) return fail('A Reel must be at least 3 seconds');
    if (ms > MAX_REEL_MS) return fail('A Reel can be at most 90 seconds');
    const c = s.crop;
    if (!c || ![c.x, c.y, c.w, c.h].every(isInt) || c.x < 0 || c.y < 0 || c.w < MIN_CROP_WIDTH || c.h <= 0) return fail('crop must be whole pixels inside the video, at least 360 wide');
    // 9:16 within 1%: any other shape would be stretched.
    if (Math.abs((c.w * 16) / (c.h * 9) - 1) > 0.01) return fail('crop must be 9:16 (portrait)');
    return { ok: true, durationMs: ms, value: { kind, spec: { asset_id: s.asset_id, start_ms: s.start_ms, end_ms: s.end_ms, crop: { x: c.x, y: c.y, w: c.w, h: c.h } } } };
  }
  if (kind === 'slideshow') {
    const photos = s.photos;
    if (!Array.isArray(photos) || photos.length < MIN_PHOTOS || photos.length > MAX_PHOTOS) return fail('A slideshow needs 3 to 12 photos');
    for (const p of photos) {
      if (typeof p?.variant_id !== 'string' || !UUID.test(p.variant_id)) return fail('Each photo needs a variant_id');
      if (!isInt(p.ms) || p.ms < MIN_PHOTO_MS || p.ms > MAX_PHOTO_MS) return fail('Each photo must show for 2 to 8 seconds');
    }
    const motion = s.motion ?? 'zoom_in';
    if (!MOTIONS.includes(motion)) return fail('Unknown motion');
    const fade = s.fade_ms ?? DEFAULT_FADE_MS;
    if (!isInt(fade) || fade < 0 || fade > MAX_FADE_MS) return fail('fade_ms must be 0 to 1000');
    const clean = photos.map((p: any) => ({ variant_id: p.variant_id as string, ms: p.ms as number }));
    const total = slideshowTimeline(clean.map((p: { ms: number }) => p.ms), fade).totalFrames;
    const durationMs = Math.round((total * 1000) / FPS);
    if (durationMs < MIN_REEL_MS) return fail('A Reel must be at least 3 seconds');
    if (durationMs > MAX_REEL_MS) return fail('A Reel can be at most 90 seconds');
    const cc = checkCrops(s.crops, clean.map((p: { variant_id: string }) => p.variant_id));
    if ('error' in cc) return fail(cc.error);
    const fc = checkFrames(s.frames, clean.map((p: { variant_id: string }) => p.variant_id));
    if ('error' in fc) return fail(fc.error);
    return { ok: true, durationMs, value: { kind, spec: { photos: clean, motion, fade_ms: fade, ...cc, ...fc } } };
  }
  return fail('kind must be video or slideshow');
}

// ---- ffmpeg arguments ----

export const BASE = ['-hide_banner', '-nostdin', '-y'];
export const VIDEO_OUT = ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-crf', '21', '-maxrate', '8M', '-bufsize', '16M', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p'];
export const AUDIO_OUT = ['-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2'];
export const TAIL = ['-movflags', '+faststart', '-map_metadata:g', '-1'];
export const SILENCE = 'anullsrc=r=48000:cl=stereo';
/** Limited-range 8-bit 4:2:0. JPEG stills are full range, and 'scale=out_range=tv' converts them. */
export const NORMALISE = 'scale=out_range=tv,format=yuv420p';

/** Trim and crop a video clip. The crop box is on the upright picture (ffmpeg turns phone video upright first). */
export function videoArgs(spec: VideoSpec, hasAudio: boolean, input: string, output: string, ov?: PreparedOverlay[]): string[] {
  const dur = secondsMs(spec.end_ms - spec.start_ms);
  const { x, y, w, h } = spec.crop;
  const vf = `crop=${w}:${h}:${x}:${y},scale=${WIDTH}:${HEIGHT}:flags=lanczos,setsar=1,fps=${FPS},${withLook(spec.look, NORMALISE)}`;
  const args = [...BASE, '-ss', secondsMs(spec.start_ms), '-t', dur, '-i', input];
  if (!hasAudio) args.push('-f', 'lavfi', '-t', dur, '-i', SILENCE);
  if (ov?.length) {
    args.push(...overlayInputArgs(ov));
    const g = videoWithOverlays(vf, ov, hasAudio ? 1 : 2);
    args.push('-filter_complex', g.graph, '-map', g.label, '-map', hasAudio ? '0:a:0' : '1:a:0');
  } else args.push('-map', '0:v:0', '-map', hasAudio ? '0:a:0' : '1:a:0', '-vf', vf);
  if (hasAudio) args.push('-af', 'apad'); // sound shorter than the picture is padded with silence; -t below cuts it to length
  args.push(...VIDEO_OUT, ...AUDIO_OUT, ...TAIL, '-t', dur, output);
  return args;
}

/** zoompan expressions for one photo that lasts `d` frames. `on` is the output frame number, 0 to d-1. */
export function motionExpr(motion: Motion, d: number): { z: string; x: string; y: string } {
  const last = Math.max(1, d - 1);
  const centreY = 'ih/2-(ih/zoom/2)';
  switch (motion) {
    case 'zoom_in': return { z: `1+0.08*on/${last}`, x: 'iw/2-(iw/zoom/2)', y: centreY };
    case 'zoom_out': return { z: `1.08-0.08*on/${last}`, x: 'iw/2-(iw/zoom/2)', y: centreY };
    case 'pan': return { z: '1.08', x: `(iw-iw/zoom)*on/${last}`, y: centreY };
    default: return { z: '1', x: 'iw/2-(iw/zoom/2)', y: centreY };
  }
}

/** The filter graph: one chain per photo, then joins. Exported for tests. */
export function slideshowGraph(spec: SlideshowSpec, tl: Timeline, ov?: PreparedOverlay[], canvas: Canvas = REEL_CANVAS): string {
  const n = spec.photos.length;
  const chains = tl.clipFrames.map((d, i) => {
    const mv = spec.frames?.[spec.photos[i].variant_id];
    const m = mv ? clipMotion({ type: 'frames', ...mv }, d, '') : motionExpr(spec.motion, d);
    // A single-frame input (no -loop): zoompan makes d frames from it. With -loop it would repeat per input frame.
    return `[${i}:v]scale=${canvas.w * PRESCALE}:${canvas.h * PRESCALE}:flags=lanczos,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${d}:s=${canvas.w}x${canvas.h}:fps=${FPS},setsar=1,settb=AVTB,${withLook(lookFor(spec.look, spec.looks, spec.photos[i].variant_id), NORMALISE)}[v${i}]`;
  });
  // Overlays go after the join and before the final format. Inputs: n photos, the silent track, then the overlay PNGs.
  const tail = (from: string) => { const o = overlayParts(ov, from, n + 1); return [...o.parts, `[${o.out}]format=yuv420p[vout]`]; };
  if (tl.fadeFrames === 0 && ov?.length) {
    return [...chains, `${Array.from({ length: n }, (_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0[xout]`, ...tail('xout')].join(';');
  }
  if (tl.fadeFrames === 0) {
    // Hard cuts: plain concat is frame exact.
    return `${chains.join(';')};${Array.from({ length: n }, (_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0,format=yuv420p[vout]`;
  }
  const joins: string[] = [];
  let prev = 'v0';
  for (let k = 1; k < n; k++) {
    const out = k === n - 1 ? 'xout' : `x${k}`;
    joins.push(`[${prev}][v${k}]xfade=transition=fade:duration=${seconds(tl.fadeFrames)}:offset=${seconds(tl.offsets[k - 1])}[${out}]`);
    prev = out;
  }
  // xfade can output 4:4:4, which H.264 High refuses; force 4:2:0 at the end.
  return `${chains.join(';')};${joins.join(';')};${tail('xout').join(';')}`;
}

/** `inputs` are the local photo files, one per entry of spec.photos (a repeated photo repeats its path). */
export function slideshowArgs(spec: SlideshowSpec, inputs: string[], output: string, ov?: PreparedOverlay[], canvas: Canvas = REEL_CANVAS): string[] {
  const tl = slideshowTimeline(spec.photos.map((p) => p.ms), spec.fade_ms);
  const dur = seconds(tl.totalFrames);
  const args = [...BASE];
  for (const f of inputs) args.push('-i', f);
  // The silent track gets the exact length of the picture: with xfade the total is shorter than the sum of the clips.
  args.push('-f', 'lavfi', '-t', dur, '-i', SILENCE, ...overlayInputArgs(ov));
  args.push('-filter_complex', slideshowGraph(spec, tl, ov, canvas), '-map', '[vout]', '-map', `${inputs.length}:a`);
  args.push(...VIDEO_OUT, '-r', String(FPS), ...AUDIO_OUT, ...TAIL, '-t', dur, output);
  return args;
}

// ---- reading ffmpeg's "-i" report (no ffprobe in the layer) ----

export interface MediaInfo {
  width: number; // upright (turned if the file says rotate 90 or 270)
  height: number;
  durationMs: number | null;
  fps: number | null;
  video: string | null;
  pixFmt: string | null;
  audio: string | null;
  sampleRate: number | null;
}

export function parseMediaInfo(stderr: string): MediaInfo {
  const lines = stderr.split('\n');
  const v = lines.find((l) => /^\s*Stream #.*: Video: /.test(l) && !/attached pic/.test(l));
  const a = lines.find((l) => /^\s*Stream #.*: Audio: /.test(l));
  const dur = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const size = v ? /,\s*(\d{2,5})x(\d{2,5})/.exec(v) : null;
  const rot = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(stderr);
  const turned = rot ? Math.abs(Math.round(Number(rot[1]))) % 180 === 90 : false;
  let width = size ? Number(size[1]) : 0;
  let height = size ? Number(size[2]) : 0;
  if (turned) [width, height] = [height, width];
  return {
    width,
    height,
    durationMs: dur ? Math.round((Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3])) * 1000) : null,
    fps: v ? Number(/([\d.]+) fps/.exec(v)?.[1] ?? NaN) || null : null,
    video: v ? (/: Video: ([a-z0-9_]+)/i.exec(v)?.[1]?.toLowerCase() ?? null) : null,
    pixFmt: v ? (/,\s*(yuvj?\d{3}p[a-z0-9]*)/.exec(v)?.[1] ?? null) : null,
    audio: a ? (/: Audio: ([a-z0-9_]+)/i.exec(a)?.[1]?.toLowerCase() ?? null) : null,
    sampleRate: a ? Number(/(\d+) Hz/.exec(a)?.[1] ?? NaN) || null : null,
  };
}

/** True when the 'moov' box comes before 'mdat' in the first bytes of an MP4 (the file plays before it is fully downloaded). */
export function moovFirst(head: Buffer): boolean {
  let pos = 0;
  while (pos + 8 <= head.length) {
    let size = head.readUInt32BE(pos);
    const type = head.toString('latin1', pos + 4, pos + 8);
    if (type === 'moov') return true;
    if (type === 'mdat') return false;
    if (size === 1) {
      if (pos + 16 > head.length) return false;
      size = Number(head.readBigUInt64BE(pos + 8));
    }
    if (size < 8) return false;
    pos += size;
  }
  return false;
}

/** What is wrong with a finished file, as plain sentences. Empty means it meets the target spec. */
export function checkOutput(info: MediaInfo, expectedMs: number, bytes: number, head: Buffer, canvas: Canvas = REEL_CANVAS): string[] {
  const bad: string[] = [];
  if (info.video !== 'h264') bad.push(`video codec is ${info.video}, not h264`);
  if (info.pixFmt !== 'yuv420p') bad.push(`pixel format is ${info.pixFmt}, not yuv420p`);
  if (info.width !== canvas.w || info.height !== canvas.h) bad.push(`size is ${info.width}x${info.height}, not ${canvas.w}x${canvas.h}`);
  if (info.fps !== FPS) bad.push(`frame rate is ${info.fps}, not ${FPS}`);
  if (info.audio !== 'aac' || info.sampleRate !== 48000) bad.push('audio is not AAC 48 kHz');
  // Container duration may exceed the picture by an audio frame: allow one video frame down, three up.
  if (info.durationMs === null || info.durationMs < expectedMs - 1000 / FPS || info.durationMs > expectedMs + 3000 / FPS) bad.push(`duration is ${info.durationMs} ms, expected ${expectedMs} ms`);
  if (bytes > MAX_OUTPUT_BYTES) bad.push(`file is ${bytes} bytes, over ${MAX_OUTPUT_BYTES}`);
  if (!moovFirst(head)) bad.push('index (moov) is not at the start of the file');
  return bad;
}

// ---- ffprobe (B5): the same MediaInfo from `ffprobe -print_format json`, plus an exact frame count ----

/** Arguments for ffprobe. `-count_frames` decodes the file once so `nb_read_frames` is exact (a Reel is at most 90 s). */
export const probeArgs = (file: string): string[] => ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-print_format', 'json', file];

export interface ProbeInfo extends MediaInfo { frames: number | null }

const ratio = (s: unknown): number | null => {
  const m = /^(\d+)\/(\d+)$/.exec(String(s ?? ''));
  return m && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : null;
};

/** Reads ffprobe JSON. Anything missing becomes null, so checkOutput reports it instead of this function throwing. */
export function mediaInfoFromProbe(json: any): ProbeInfo {
  const streams: any[] = Array.isArray(json?.streams) ? json.streams : [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === 'audio');
  const rot = Number(v?.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0);
  const turned = Math.abs(Math.round(rot)) % 180 === 90;
  let width = Number(v?.width ?? 0);
  let height = Number(v?.height ?? 0);
  if (turned) [width, height] = [height, width];
  const dur = Number(json?.format?.duration);
  const fps = ratio(v?.avg_frame_rate) ?? ratio(v?.r_frame_rate);
  return {
    width,
    height,
    durationMs: Number.isFinite(dur) ? Math.round(dur * 1000) : null,
    fps: fps === null ? null : Math.round(fps * 1000) / 1000,
    video: v ? String(v.codec_name ?? '').toLowerCase() || null : null,
    pixFmt: v?.pix_fmt ?? null,
    audio: a ? String(a.codec_name ?? '').toLowerCase() || null : null,
    sampleRate: a ? Number(a.sample_rate) || null : null,
    frames: v && Number.isInteger(Number(v.nb_read_frames)) ? Number(v.nb_read_frames) : null,
  };
}

/** checkOutput plus: the picture has exactly the planned number of frames (0 frames of drift). */
export function checkBeatOutput(info: ProbeInfo, totalFrames: number, bytes: number, head: Buffer, canvas: Canvas = REEL_CANVAS): string[] {
  const bad = checkOutput(info, Math.round((totalFrames * 1000) / FPS), bytes, head, canvas);
  if (info.frames !== totalFrames) bad.push(`picture has ${info.frames} frames, expected ${totalFrames}`);
  return bad;
}
