/**
 * Builds a FileInfo (from @frys/ad-specs) out of text the caller already has: the stderr of
 * `ffmpeg -i file`, the first bytes of the file, and optional extras. Pure: no ffmpeg run here.
 * Width, height, fps, codecs, pix_fmt, sample rate and duration come from parseMediaInfo
 * (reel-args.ts), so there is one ffmpeg-text parser in the service.
 */
import type { FileInfo } from '@frys/ad-specs';
import { parseMediaInfo } from '../reel-args.js';
import { walkMp4 } from './mp4.js';

export interface ProbeInput {
  /** stderr of `ffmpeg -hide_banner -i <file>` (it exits non-zero with "At least one output file"; that is fine). */
  stderr: string;
  /** Total size of the file in bytes (S3 HEAD ContentLength). */
  bytes?: number;
  /** First 1-2 MB of the file. Enables moov_first and no_edit_list for MP4/MOV. */
  head?: Buffer;
  /** stderr of `ffmpeg -i f -vf vfrdet -an -f null -`. Best evidence for constant frame rate. */
  vfrdet?: string;
  /** Number of video frames (`-c copy -f null -` prints `frame=  330`). Used when vfrdet is absent. */
  frameCount?: number;
  /** True when our own encode ran with `-r N` and CFR sync. Used when neither vfrdet nor frameCount is given. */
  encodedCfr?: boolean;
}

export function parseVfrdet(text: string): boolean | undefined {
  const m = /VFR:\s*([\d.]+)\s*\((\d+)\/(\d+)\)/.exec(text);
  return m ? Number(m[2]) === 0 : undefined;
}

/** Last `frame=  N` in an ffmpeg progress line. */
export function parseFrameCount(text: string): number | undefined {
  const all = [...text.matchAll(/frame=\s*(\d+)/g)];
  const last = all[all.length - 1];
  return last ? Number(last[1]) : undefined;
}

function kbps(line: string | undefined): number | undefined {
  const m = line ? /,\s*(\d+) kb\/s/.exec(line) : null;
  return m ? Number(m[1]) : undefined;
}

function channels(line: string): number | undefined {
  if (/\bmono\b/.test(line)) return 1;
  if (/\bstereo\b/.test(line)) return 2;
  const n = /(\d+) channels/.exec(line);
  if (n) return Number(n[1]);
  const l = /,\s*(\d)\.(\d)(?:\([^)]*\))?\s*,/.exec(line); // 5.1, 7.1
  return l ? Number(l[1]) + Number(l[2]) : undefined;
}

function containerOf(stderr: string, video: string | null, brand: string | null): string | undefined {
  const fmt = /Input #0, ([^\n]*?), from /.exec(stderr)?.[1];
  if (!fmt) return undefined;
  if (/\bmp4\b/.test(fmt)) return brand === 'qt  ' ? 'mov' : 'mp4';
  if (/png/.test(fmt) || video === 'png') return 'png';
  if (/jpeg|mjpeg/.test(fmt) || video === 'mjpeg') return 'jpg';
  if (/bmp/.test(fmt) || video === 'bmp') return 'bmp';
  return fmt.split(',')[0];
}

export function buildFileInfo(p: ProbeInput): FileInfo {
  const m = parseMediaInfo(p.stderr);
  const lines = p.stderr.split('\n');
  const vLine = lines.find((l) => /^\s*Stream #.*: Video: /.test(l) && !/attached pic/.test(l));
  const aLine = lines.find((l) => /^\s*Stream #.*: Audio: /.test(l));
  const isMp4 = /Input #0, [^\n]*\bmp4\b/.test(p.stderr);
  const walk = p.head && isMp4 ? walkMp4(p.head) : null;
  const info: FileInfo = {};

  const container = containerOf(p.stderr, m.video, walk?.brand ?? null);
  if (container) info.container = container;
  if (m.width > 0 && m.height > 0) {
    info.width = m.width;
    info.height = m.height;
  }
  if (p.bytes !== undefined) info.bytes = p.bytes;
  if (m.durationMs !== null) info.durationMs = m.durationMs;
  if (m.video) info.videoCodec = m.video;
  if (m.pixFmt) info.pixFmt = m.pixFmt;
  const sar = vLine ? /\[SAR (\d+:\d+)/.exec(vLine)?.[1] : undefined;
  if (sar) info.sar = sar;
  if (m.fps) info.fps = m.fps;

  const vk = kbps(vLine);
  const ak = kbps(aLine);
  const total = /bitrate: (\d+) kb\/s/.exec(p.stderr);
  if (total) info.totalKbps = Number(total[1]);
  if (vk !== undefined) info.videoKbps = vk;
  else if (info.totalKbps !== undefined && vLine) info.videoKbps = Math.max(0, info.totalKbps - (ak ?? 0));

  // Audio presence is only knowable from a real ffmpeg listing (it has an Input line).
  if (container) info.hasAudio = !!aLine;
  if (aLine) {
    if (m.audio) info.audioCodec = m.audio;
    if (ak !== undefined) info.audioKbps = ak;
    if (m.sampleRate) info.audioSampleRateHz = m.sampleRate;
    const ch = channels(aLine);
    if (ch !== undefined) info.audioChannels = ch;
  }

  // Constant frame rate: vfrdet beats a frame count, which beats "our encoder was told to".
  let cfr: boolean | undefined = p.vfrdet ? parseVfrdet(p.vfrdet) : undefined;
  if (cfr === undefined && p.frameCount !== undefined && m.fps && m.durationMs) {
    // shortcut: a matching count does not prove constant spacing; it catches the common drop/dup case. Run vfrdet to be sure.
    cfr = Math.abs(p.frameCount - (m.fps * m.durationMs) / 1000) <= 1.5;
  }
  if (cfr === undefined && p.encodedCfr) cfr = true;
  if (cfr !== undefined) info.constantFps = cfr;

  if (walk) {
    info.moovFirst = walk.moovFirst;
    if (walk.hasEditList !== undefined) info.hasEditList = walk.hasEditList;
  }
  return info;
}
