// ffmpeg arguments for one ad video variant. Pure: no ffmpeg run, no files.
// The input is the clean 1080x1920 master (no overlays, no music). V3a makes 9:16 files only: no crop, no blur-fill (V3b).
// P0 spike (.review/creative-P0-spike.md): the Reel encode fails Amazon on fps, video bitrate and audio, so Amazon has its own profile.
// -use_editlist 0 is deliberately NOT added: it moves video about 67 ms against audio, and the edit-list check is a warning on Meta slots
// until a real Meta upload rejects a file (conductor decision, 2026-12-24).
import { BASE, SILENCE, TAIL, VIDEO_OUT } from '../reel-args.js';

export type Profile = 'std30' | 'amazon2997';

export interface EncodeInput {
  src: string;
  out: string;
  profile: Profile;
  size: { w: number; h: number };
}

/** Frame rate each profile writes. Amazon accepts only 23.976, 24, 25 and 29.97, constant. */
export const PROFILE_FPS: Record<Profile, string> = { std30: '30', amazon2997: '30000/1001' };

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
  if (i.profile === 'amazon2997') {
    // x264 does not pad a still picture up to a minimum bitrate by itself. nal-hrd=cbr writes filler so the file stays at the floor.
    // shortcut: one pass, unmeasured on the arm64 layer binary. Upgrade to 2-pass if a real file measures under 4 Mbps.
    const k = AMAZON_VIDEO_KBPS;
    return [
      ...BASE, '-i', i.src, '-f', 'lavfi', '-i', SILENCE,
      '-map', '0:v:0', '-map', '1:a:0', '-vf', vf, '-r', fps, '-fps_mode', 'cfr',
      '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-b:v', `${k}k`, '-minrate', `${k}k`, '-maxrate', `${k}k`, '-bufsize', `${k * 2}k`,
      '-x264-params', 'nal-hrd=cbr:force-cfr=1', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', `${AMAZON_AUDIO_KBPS}k`, '-ar', '48000', '-ac', '2', '-shortest',
      ...TAIL, i.out,
    ];
  }
  return [...BASE, '-i', i.src, '-map', '0:v:0', '-vf', vf, '-r', fps, '-fps_mode', 'cfr', ...VIDEO_OUT, '-an', ...TAIL, i.out];
}

/** The profile a slot uses. A video slot with no profile named gets the standard one. */
export const profileFor = (slotProfile: string | null): Profile => (slotProfile === 'amazon2997' ? 'amazon2997' : 'std30');
