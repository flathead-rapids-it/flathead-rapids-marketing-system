/**
 * fileChecks: evaluates the file rules of one ad slot against a measured FileInfo.
 * Implements `FileChecker` from @frys/ad-specs. Pure. Severity, tag and limits come from the
 * slot's rules; nothing is hard-coded here. A rule whose measurement is missing FAILS (fail
 * closed) with the message "not measured: <field>", at the rule's own severity.
 */
import type { CheckResult, FileCheckInput, FileChecker, FileInfo } from '@frys/ad-specs';

type Rule = FileCheckInput['slot']['rules'][number];

// Same ids as FILE_CHECK_IDS in @frys/ad-specs (type-only import here keeps this module free of a runtime dependency).
const FILE_CHECKS: ReadonlySet<string> = new Set([
  'ratio', 'size_min', 'size_exact', 'container', 'codec', 'pix_fmt', 'sar', 'cfr', 'fps', 'audio',
  'audio_absent', 'bitrate', 'moov_first', 'no_edit_list', 'bytes', 'duration',
]);

/** fps in a file are rounded by ffmpeg (29.97 for 30000/1001); accept this much either way. */
const FPS_TOL = 0.02;

function out(r: Rule, ok: boolean, message: string, evidence?: string | number): CheckResult {
  return {
    id: r.check as CheckResult['id'],
    rule: r.id,
    level: r.severity,
    ok,
    tag: r.tag,
    message,
    ...(evidence !== undefined ? { evidence } : {}),
  };
}

const missing = (r: Rule, field: string): CheckResult => out(r, false, `not measured: ${field}`);

function one(r: Rule, info: FileInfo, audioPolicy: string | undefined): CheckResult | null {
  const val = r.value as any; // shape per check is fixed by the slot tables in @frys/ad-specs
  switch (r.check) {
    case 'ratio': {
      if (!info.width || !info.height) return missing(r, 'width/height');
      const want = val.w / val.h;
      const got = info.width / info.height;
      const off = Math.abs(got / want - 1);
      const tol = val.tolerance ?? 0;
      return out(r, off <= tol + 1e-9, off <= tol + 1e-9 ? `ratio ${info.width}x${info.height} fits ${val.w}:${val.h}` : `ratio ${info.width}x${info.height} is not ${val.w}:${val.h} (off by ${(off * 100).toFixed(2)}%, allowed ${(tol * 100).toFixed(2)}%)`, `${info.width}x${info.height}`);
    }
    case 'size_min': {
      if (!info.width || !info.height) return missing(r, 'width/height');
      const ok = info.width >= (val.w ?? 0) && info.height >= (val.h ?? 0);
      const need = `${val.w ?? 'any'}${val.h ? `x${val.h}` : ' px wide'}`;
      return out(r, ok, ok ? `size ${info.width}x${info.height} meets minimum ${need}` : `size ${info.width}x${info.height} is under the minimum ${need}`, `${info.width}x${info.height}`);
    }
    case 'size_exact': {
      if (!info.width || !info.height) return missing(r, 'width/height');
      const ok = info.width === val.w && info.height === val.h;
      return out(r, ok, ok ? `size is ${val.w}x${val.h}` : `size is ${info.width}x${info.height}, wanted ${val.w}x${val.h}`, `${info.width}x${info.height}`);
    }
    case 'container': {
      if (!info.container) return missing(r, 'container');
      const ok = (val as string[]).includes(info.container);
      return out(r, ok, ok ? `container ${info.container}` : `container ${info.container} is not one of ${(val as string[]).join(', ')}`, info.container);
    }
    case 'codec': {
      const bad: string[] = [];
      if (val.video) {
        if (!info.videoCodec) return missing(r, 'videoCodec');
        if (!val.video.includes(info.videoCodec)) bad.push(`video ${info.videoCodec} (want ${val.video.join('/')})`);
      }
      // No audio stream is the `audio` / `audio_absent` checks' business, not a codec fault.
      if (val.audio && info.hasAudio) {
        if (!info.audioCodec) return missing(r, 'audioCodec');
        if (!val.audio.includes(info.audioCodec)) bad.push(`audio ${info.audioCodec} (want ${val.audio.join('/')})`);
      }
      return out(r, bad.length === 0, bad.length === 0 ? `codecs ${info.videoCodec ?? ''}${info.audioCodec ? `/${info.audioCodec}` : ''} ok` : `codec: ${bad.join('; ')}`, info.videoCodec);
    }
    case 'pix_fmt': {
      if (!info.pixFmt) return missing(r, 'pixFmt');
      const ok = info.pixFmt === val;
      return out(r, ok, ok ? `pix_fmt ${info.pixFmt}` : `pix_fmt is ${info.pixFmt}, wanted ${val}`, info.pixFmt);
    }
    case 'sar': {
      if (!info.sar) return missing(r, 'sar');
      const ok = info.sar === val;
      return out(r, ok, ok ? `SAR ${info.sar}` : `SAR is ${info.sar}, wanted ${val}`, info.sar);
    }
    case 'cfr': {
      if (info.constantFps === undefined) return missing(r, 'constantFps');
      return out(r, info.constantFps, info.constantFps ? 'constant frame rate' : 'frame rate is not constant', info.constantFps ? 'cfr' : 'vfr');
    }
    case 'fps': {
      if (info.fps === undefined) return missing(r, 'fps');
      const allowed = val.allowed as number[];
      const fpsOk = allowed.some((a) => Math.abs(a - info.fps!) <= FPS_TOL);
      if (!fpsOk) return out(r, false, `fps ${info.fps} is not one of ${allowed.join(', ')}`, info.fps);
      if (val.constant) {
        if (info.constantFps === undefined) return missing(r, 'constantFps');
        if (!info.constantFps) return out(r, false, `fps ${info.fps} is not constant`, info.fps);
      }
      return out(r, true, `fps ${info.fps}${val.constant ? ' constant' : ''}`, info.fps);
    }
    case 'audio': {
      if (info.hasAudio === undefined) return missing(r, 'hasAudio');
      if (!info.hasAudio) {
        // A silent file is a choice when audio_policy is none. It only excuses a warn rule; a vendor error stays an error.
        if (audioPolicy === 'none' && r.severity === 'warn') return out(r, true, 'no audio track (audio_policy none)');
        return out(r, false, 'no audio track');
      }
      const bad: string[] = [];
      if (val.codecs) {
        if (!info.audioCodec) return missing(r, 'audioCodec');
        if (!val.codecs.includes(info.audioCodec)) bad.push(`codec ${info.audioCodec} (want ${val.codecs.join('/')})`);
      }
      if (val.minKbps !== undefined) {
        if (info.audioKbps === undefined) return missing(r, 'audioKbps');
        if (info.audioKbps < val.minKbps) bad.push(`${info.audioKbps} kbps (min ${val.minKbps})`);
      }
      if (val.sampleRatesHz) {
        if (!info.audioSampleRateHz) return missing(r, 'audioSampleRateHz');
        if (!val.sampleRatesHz.includes(info.audioSampleRateHz)) bad.push(`${info.audioSampleRateHz} Hz (want ${val.sampleRatesHz.join('/')})`);
      }
      if (val.minChannels !== undefined) {
        if (info.audioChannels === undefined) return missing(r, 'audioChannels');
        if (info.audioChannels < val.minChannels) bad.push(`${info.audioChannels} channel(s) (min ${val.minChannels})`);
      }
      return out(r, bad.length === 0, bad.length === 0 ? `audio ${info.audioCodec} ${info.audioKbps ?? '?'} kbps ok` : `audio: ${bad.join('; ')}`, info.audioKbps);
    }
    case 'audio_absent': {
      // Applies only when the master says the file must be silent.
      if (val?.when === 'audio_policy=none' && audioPolicy !== 'none') return null;
      if (info.hasAudio === undefined) return missing(r, 'hasAudio');
      return out(r, !info.hasAudio, info.hasAudio ? 'file has an audio track but audio_policy is none' : 'no audio track, as audio_policy says', info.hasAudio ? 'audio' : 'none');
    }
    case 'bitrate': {
      const k = info.videoKbps;
      if (k === undefined) return missing(r, 'videoKbps');
      const ok = k >= val.minKbps;
      return out(r, ok, ok ? `video ${k} kbps meets ${val.minKbps}` : `video ${k} kbps is under ${val.minKbps}`, k);
    }
    case 'moov_first': {
      if (info.moovFirst === undefined) return missing(r, 'moovFirst');
      return out(r, info.moovFirst, info.moovFirst ? 'moov box is at the start' : 'moov box is not at the start (needs +faststart)', info.moovFirst ? 'first' : 'last');
    }
    case 'no_edit_list': {
      if (info.hasEditList === undefined) return missing(r, 'hasEditList');
      return out(r, !info.hasEditList, info.hasEditList ? 'file has an edit list (edts/elst)' : 'no edit list', info.hasEditList ? 'elst' : 'none');
    }
    case 'bytes': {
      if (info.bytes === undefined) return missing(r, 'bytes');
      const lo = val.min as number | undefined;
      const hi = val.max as number | undefined;
      const ok = (hi === undefined || info.bytes <= hi) && (lo === undefined || info.bytes >= lo);
      return out(r, ok, ok ? `${info.bytes} bytes within limits` : `${info.bytes} bytes is outside ${lo ?? 0} to ${hi ?? 'no limit'}`, info.bytes);
    }
    case 'duration': {
      if (info.durationMs === undefined) return missing(r, 'durationMs');
      const d = info.durationMs;
      const ok = (val.minMs === undefined || d >= val.minMs) && (val.maxMs === undefined || d <= val.maxMs);
      return out(r, ok, ok ? `length ${(d / 1000).toFixed(1)} s is in range` : `length ${(d / 1000).toFixed(1)} s is outside ${val.minMs !== undefined ? val.minMs / 1000 : 0} to ${val.maxMs !== undefined ? val.maxMs / 1000 : 'no limit'} s`, d);
    }
    default:
      return null;
  }
}

export const fileChecks: FileChecker = ({ slot, info, audio_policy }) => {
  const results: CheckResult[] = [];
  for (const r of slot.rules) {
    if (!FILE_CHECKS.has(r.check)) continue;
    const res = one(r, info, audio_policy);
    if (res) results.push(res);
  }
  return results;
};
