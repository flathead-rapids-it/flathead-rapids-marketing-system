// ffmpeg arguments for one reframed ad video (V3b). Pure: no ffmpeg run, no files.
// Input is the clip, the clean Reel file, or a photo. Output is one slot-sized, constant-frame-rate H.264 file with no audio
// (Amazon gets a silent AAC track: its audio rule is an error). Same rules as V3a: no -use_editlist, metadata stripped, +faststart.
import { BASE, FPS, SILENCE, TAIL, secondsMs } from '../../reel-args.js';
import { AMAZON_AUDIO_KBPS, AMAZON_VIDEO_KBPS, PROFILE_FPS, type Profile } from '../encode.js';
import type { FitPlan } from './fit.js';

/** How the video bitrate is steered. crf = quality target (a still picture can come out under a vendor floor). cbr = near-constant, x264 pads to it. */
export type Rate = { kind: 'crf'; crf: number } | { kind: 'cbr'; kbps: number };

export const CRF_STANDARD = 21;
/** For a slot with a bitrate floor (TikTok 516 kbps): a higher quality target first. A measured miss is re-encoded as cbr (see job.ts). */
export const CRF_FLOOR = 16;
/** cbr target as a multiple of the floor, so a small drift still passes. */
export const FLOOR_HEADROOM = 1.3;

export interface ReframeInput {
  src: string;
  out: string;
  /** 'image' loops one still picture; 'video' reads a file (from startMs). */
  input: 'video' | 'image';
  startMs?: number;
  /** Output length in whole frames (already trimmed on a beat when there is a beat plan). */
  frames: number;
  fit: FitPlan;
  profile: Profile;
  size: { w: number; h: number };
  /** Ignored for amazon2997, which is always cbr at 4.5 Mbps. */
  rate: Rate;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The filter graph. Always ends in [v]. */
export function reframeGraph(fit: FitPlan, size: { w: number; h: number }, still: boolean): string {
  const { w, h } = size;
  const head = still ? 'scale=out_range=tv,format=yuv420p,' : ''; // JPEG is full range; the Reel code normalises the same way
  const tail = 'setsar=1';
  if (fit.mode === 'scale') return `[0:v]${head}scale=${w}:${h}:flags=lanczos,${tail}[v]`;
  if (fit.mode === 'crop') {
    const c = fit.crop;
    return `[0:v]${head}crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${w}:${h}:flags=lanczos,${tail}[v]`;
  }
  // blur-fill: the whole picture sits centred over a blurred, enlarged copy of itself. No black bars (Amazon forbids them).
  // The background is made small first (a quarter size), blurred, then enlarged: cheap, and a blur hides the loss anyway.
  const bw = even(w / 4);
  const bh = even(h / 4);
  return (
    `[0:v]${head}split=2[a][b];` +
    `[a]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=10:2,scale=${w}:${h}:flags=bilinear[bg];` +
    `[b]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos[fg];` +
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,${tail}[v]`
  );
}

function videoOut(rate: Rate): string[] {
  const common = ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p'];
  if (rate.kind === 'crf') return [...common, '-crf', String(rate.crf), '-maxrate', '8M', '-bufsize', '16M'];
  const k = `${rate.kbps}k`;
  // x264 does not pad a still picture up to a minimum by itself; nal-hrd=cbr writes filler so the file stays at the floor.
  return [...common, '-b:v', k, '-minrate', k, '-maxrate', k, '-bufsize', `${rate.kbps * 2}k`, '-x264-params', 'nal-hrd=cbr:force-cfr=1'];
}

export function reframeArgs(i: ReframeInput): string[] {
  const args = [...BASE];
  if (i.input === 'image') args.push('-loop', '1', '-framerate', String(FPS));
  else if (i.startMs && i.startMs > 0) args.push('-ss', secondsMs(i.startMs));
  args.push('-i', i.src);
  const amazon = i.profile === 'amazon2997';
  if (amazon) args.push('-f', 'lavfi', '-i', SILENCE);
  args.push('-filter_complex', reframeGraph(i.fit, i.size, i.input === 'image'), '-map', '[v]');
  if (amazon) args.push('-map', '1:a:0');
  args.push('-r', PROFILE_FPS[i.profile], '-fps_mode', 'cfr', '-frames:v', String(i.frames));
  args.push(...videoOut(amazon ? { kind: 'cbr', kbps: AMAZON_VIDEO_KBPS } : i.rate));
  if (amazon) args.push('-c:a', 'aac', '-b:a', `${AMAZON_AUDIO_KBPS}k`, '-ar', '48000', '-ac', '2', '-shortest');
  else args.push('-an');
  args.push(...TAIL, i.out);
  return args;
}

/** The first rate for a slot: a higher quality target when the slot has a bitrate floor, the Reel's own target otherwise. */
export const firstRate = (floorKbps: number | null): Rate => ({ kind: 'crf', crf: floorKbps ? CRF_FLOOR : CRF_STANDARD });
/** The retry rate after a measured miss. */
export const floorRate = (floorKbps: number): Rate => ({ kind: 'cbr', kbps: Math.ceil(floorKbps * FLOOR_HEADROOM) });
