// ffmpeg arguments for one ad video variant. Pure: no ffmpeg run, no files.
// The input is the clean 1080x1920 master (no overlays, no music). V3a makes 9:16 files only: no crop, no blur-fill (V3b).
// P0 spike (.review/creative-P0-spike.md): the Reel encode fails Amazon on fps, video bitrate and audio, so Amazon has its own profile.
// -use_editlist 0 is deliberately NOT added: it moves video about 67 ms against audio, and the edit-list check is a warning on Meta slots
// until a real Meta upload rejects a file (conductor decision, 2026-12-24).
import { BASE, SILENCE, TAIL, VIDEO_OUT } from '../reel-args.js';
import { overlayInputArgs, videoWithOverlays, type PreparedOverlay } from '../reel-overlays.js';

export type Profile = 'std30' | 'amazon2997';

export interface EncodeInput {
  src: string;
  out: string;
  profile: Profile;
  size: { w: number; h: number };
  /** Overlay PNGs laid over the picture (creative-render/overlays.ts). None: the graph is the plain -vf chain. */
  overlays?: PreparedOverlay[];
  /** Ignored for amazon2997. Default: the Reel's own quality target. A retry after a measured bitrate miss passes cbr. */
  rate?: Rate;
}

/** How the video bitrate is steered. crf = quality target (a still picture can come out under a vendor floor). cbr = near-constant, x264 pads to it. */
export type Rate = { kind: 'crf'; crf: number } | { kind: 'cbr'; kbps: number };

/** Frame rate each profile writes, as [numerator, denominator]. Amazon accepts only 23.976, 24, 25 and 29.97, constant. */
const RATES: Record<Profile, readonly [number, number]> = { std30: [30, 1], amazon2997: [30000, 1001] };
/** The same rate as an ffmpeg `-r` value ('30', '30000/1001') and as a number (29.97...). One table, two spellings. */
export const PROFILE_FPS = Object.fromEntries(Object.entries(RATES).map(([k, [n, d]]) => [k, d === 1 ? String(n) : `${n}/${d}`])) as Record<Profile, string>;
export const PROFILE_FPS_NUM = Object.fromEntries(Object.entries(RATES).map(([k, [n, d]]) => [k, n / d])) as Record<Profile, number>;

export function videoOut(rate: Rate): string[] {
  const common = ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p'];
  if (rate.kind === 'crf') return [...common, '-crf', String(rate.crf), '-maxrate', '8M', '-bufsize', '16M'];
  const k = `${rate.kbps}k`;
  // x264 does not pad a still picture up to a minimum by itself; nal-hrd=cbr writes filler so the file stays at the floor.
  return [...common, '-b:v', k, '-minrate', k, '-maxrate', k, '-bufsize', `${rate.kbps * 2}k`, '-x264-params', 'nal-hrd=cbr:force-cfr=1'];
}

/** cbr target as a multiple of the floor, so a small drift still passes. */
export const FLOOR_HEADROOM = 1.3;
/** The retry rate after a measured miss. */
export const floorRate = (floorKbps: number): Rate => ({ kind: 'cbr', kbps: Math.ceil(floorKbps * FLOOR_HEADROOM) });

/** The slot's video bitrate floor in kbps (TikTok 516), or null. */
export const bitrateFloor = (slot: { rules: ReadonlyArray<{ check: string; value: unknown }> }): number | null =>
  (slot.rules.find((r) => r.check === 'bitrate' && (r.value as any)?.minKbps)?.value as any)?.minKbps ?? null;

/**
 * Encodes, measures, and when the slot has a bitrate floor that a quality target missed, encodes once more near-constant (M4).
 * Shared by every video path (9:16 Reel, reframe, slideshow canvas). Amazon is always cbr, so it never retries.
 */
export async function encodeMeasured<T extends { info: { videoKbps?: number | null } }>(
  floor: number | null, profile: Profile, run: (rate?: Rate) => Promise<void>, measure: () => Promise<T>
): Promise<T> {
  await run();
  let m = await measure();
  if (floor && profile !== 'amazon2997' && (m.info.videoKbps ?? 0) < floor) {
    await run(floorRate(floor));
    m = await measure();
  }
  return m;
}

/** Video bitrate floor for Amazon site-served ads is 4 Mbps; we ask for 4.5 so a small drift still passes. */
export const AMAZON_VIDEO_KBPS = 4500;
export const AMAZON_AUDIO_KBPS = 192;

/**
 * audio_policy is always 'none' here (a master with music is blocked before this):
 *  std30       no audio track (-an), so the audio_absent check passes.
 *  amazon2997  Amazon requires an AAC 192 kbps stereo track, so a silent one is added. The audio_absent house warning will show; the
 *              vendor rule wins.
 */
export function encodeArgs(i: EncodeInput): string[] {
  const vf = `scale=${i.size.w}:${i.size.h}:flags=lanczos,setsar=1`;
  const fps = PROFILE_FPS[i.profile];
  const amazon = i.profile === 'amazon2997';
  const ov = i.overlays ?? [];
  const g = ov.length ? videoWithOverlays(vf, ov, amazon ? 2 : 1) : null; // inputs: 0 picture, [1 silence,] then the overlay PNGs
  const inputs = [...BASE, '-i', i.src, ...(amazon ? ['-f', 'lavfi', '-i', SILENCE] : []), ...overlayInputArgs(ov)];
  const picture = g ? ['-filter_complex', g.graph, '-map', g.label] : ['-map', '0:v:0', '-vf', vf];
  if (amazon) {
    // x264 does not pad a still picture up to a minimum bitrate by itself. nal-hrd=cbr writes filler so the file stays at the floor.
    // shortcut: one pass, unmeasured on the arm64 layer binary. Upgrade to 2-pass if a real file measures under 4 Mbps.
    const k = AMAZON_VIDEO_KBPS;
    return [
      ...inputs, ...picture, '-map', '1:a:0', '-r', fps, '-fps_mode', 'cfr',
      '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-b:v', `${k}k`, '-minrate', `${k}k`, '-maxrate', `${k}k`, '-bufsize', `${k * 2}k`,
      '-x264-params', 'nal-hrd=cbr:force-cfr=1', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', `${AMAZON_AUDIO_KBPS}k`, '-ar', '48000', '-ac', '2', '-shortest',
      ...TAIL, i.out,
    ];
  }
  return [...inputs, ...picture, '-r', fps, '-fps_mode', 'cfr', ...(i.rate ? videoOut(i.rate) : VIDEO_OUT), '-an', ...TAIL, i.out];
}

/** The profile a slot uses. A video slot with no profile named gets the standard one. */
export const profileFor = (slotProfile: string | null): Profile => (slotProfile === 'amazon2997' ? 'amazon2997' : 'std30');
