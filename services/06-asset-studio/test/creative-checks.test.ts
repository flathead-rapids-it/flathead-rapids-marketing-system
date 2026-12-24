import { readFileSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSlot, requiredFileChecks, ruleApplies, slotStatus, type FileInfo } from '@frys/ad-specs';
import { buildFileInfo, fileChecks, parseFrameCount, parseVfrdet, walkMp4 } from '../src/creative-checks/index.js';

const FX = join(__dirname, 'fixtures', 'creative-checks');
const bin = (n: string) => readFileSync(join(FX, n));
const txt = (n: string) => readFileSync(join(FX, n), 'utf8');

const slot = (id: string) => {
  const s = getSlot(id);
  if (!s) throw new Error(`no slot ${id}`);
  return s;
};
const byRule = (rs: ReturnType<typeof fileChecks>, check: string) => rs.filter((r) => r.id === check);

describe('walkMp4', () => {
  it('finds edts/elst in both tracks of a default ffmpeg MP4', () => {
    const w = walkMp4(bin('elst.mp4'));
    expect(w.brand).toBe('isom');
    expect(w.moovFirst).toBe(true);
    expect(w.hasEditList).toBe(true);
    expect(w.tracks.map((t) => t.handler)).toEqual(['vide', 'soun']);
    expect(w.tracks.every((t) => t.hasElst)).toBe(true);
  });

  it('sees no edit list after -use_editlist 0', () => {
    const w = walkMp4(bin('noelst.mp4'));
    expect(w.hasEditList).toBe(false);
    expect(w.tracks.some((t) => t.hasEdts)).toBe(false);
  });

  it('reports moov last when there is no faststart', () => {
    const w = walkMp4(bin('tail.mp4'));
    expect(w.moovFirst).toBe(false);
    expect(w.boxes.indexOf('mdat')).toBeLessThan(w.boxes.indexOf('moov'));
  });

  it('says unknown, not false, when moov is not in the bytes read', () => {
    const w = walkMp4(bin('tail.mp4').subarray(0, 200));
    expect(w.hasEditList).toBeUndefined();
    expect(w.moovComplete).toBe(false);
  });

  it('survives garbage', () => {
    expect(walkMp4(Buffer.from([0, 0, 0, 1, 1, 2, 3])).hasEditList).toBeUndefined();
    expect(walkMp4(Buffer.alloc(0)).boxes).toEqual([]);
  });
});

describe('buildFileInfo', () => {
  it('reads an MP4 listing and the box walk', () => {
    const i = buildFileInfo({ stderr: txt('elst.stderr.txt'), head: bin('elst.mp4'), bytes: 21020, vfrdet: 'VFR:0.000000 (0/29)' });
    expect(i).toMatchObject({
      container: 'mp4', width: 96, height: 160, bytes: 21020, durationMs: 1000, videoCodec: 'h264', pixFmt: 'yuv420p',
      sar: '1:1', fps: 30, videoKbps: 84, totalKbps: 168, hasAudio: true, audioCodec: 'aac', audioKbps: 62,
      audioSampleRateHz: 48000, audioChannels: 2, constantFps: true, moovFirst: true, hasEditList: true,
    });
  });

  it('sees a silent file and an image', () => {
    expect(buildFileInfo({ stderr: txt('silent.stderr.txt') }).hasAudio).toBe(false);
    const img = buildFileInfo({ stderr: txt('img.stderr.txt'), head: bin('img.png'), bytes: 2150 });
    expect(img).toMatchObject({ container: 'png', width: 96, height: 160, hasAudio: false });
    expect(img.hasEditList).toBeUndefined();
  });

  it('picks cfr evidence: vfrdet, then frame count, then encoder args', () => {
    const stderr = txt('elst.stderr.txt');
    expect(buildFileInfo({ stderr, vfrdet: 'VFR:0.4 (12/29)', encodedCfr: true }).constantFps).toBe(false);
    expect(buildFileInfo({ stderr, frameCount: 30 }).constantFps).toBe(true);
    expect(buildFileInfo({ stderr, frameCount: 22 }).constantFps).toBe(false);
    expect(buildFileInfo({ stderr, encodedCfr: true }).constantFps).toBe(true);
    expect(buildFileInfo({ stderr }).constantFps).toBeUndefined();
  });

  it('parses vfrdet and frame count text', () => {
    expect(parseVfrdet('[Parsed_vfrdet_0 @ 0x1] VFR:0.000000 (0/329)')).toBe(true);
    expect(parseVfrdet('VFR:0.250000 (80/329)')).toBe(false);
    expect(parseVfrdet('nothing')).toBeUndefined();
    expect(parseFrameCount('frame=   10 fps=0\nframe=  330 fps=0 q=-0.0')).toBe(330);
  });
});

describe('fileChecks', () => {
  const elst = buildFileInfo({ stderr: txt('elst.stderr.txt'), head: bin('elst.mp4'), bytes: 21020, encodedCfr: true });
  const noelst = buildFileInfo({ stderr: txt('elst.stderr.txt'), head: bin('noelst.mp4'), bytes: 20956, encodedCfr: true });

  it('evaluates exactly the slot rules that are file checks', () => {
    const s = slot('meta.ig_reels.video');
    const got = fileChecks({ slot: s, info: elst }).map((r) => r.rule);
    expect(got).toEqual(requiredFileChecks(s).filter((r) => r.check !== 'audio_absent' && ruleApplies(r, elst)).map((r) => r.id));
  });

  it('no_edit_list is a warn: fails on an edit list, passes without', () => {
    const s = slot('meta.ig_reels.video');
    const bad = byRule(fileChecks({ slot: s, info: elst }), 'no_edit_list')[0];
    expect(bad).toMatchObject({ ok: false, level: 'warn', evidence: 'elst' });
    expect(byRule(fileChecks({ slot: s, info: noelst }), 'no_edit_list')[0].ok).toBe(true);
    // a warn alone never blocks the slot
    const all = fileChecks({ slot: s, info: { ...elst, width: 1080, height: 1920, durationMs: 11_000 } });
    expect(all.filter((r) => !r.ok && r.level === 'error')).toEqual([]);
    expect(slotStatus(s, all)).not.toBe('invalid');
  });

  it('flags a small frame as an error', () => {
    const r = byRule(fileChecks({ slot: slot('meta.ig_reels.video'), info: elst }), 'size_min')[0];
    expect(r).toMatchObject({ ok: false, level: 'error' });
  });

  it('TikTok bitrate floor is 516 kbps', () => {
    const s = slot('tiktok.in_feed.video_9x16');
    expect(byRule(fileChecks({ slot: s, info: { ...elst, videoKbps: 515 } }), 'bitrate')[0]).toMatchObject({ ok: false, level: 'error' });
    expect(byRule(fileChecks({ slot: s, info: { ...elst, videoKbps: 516 } }), 'bitrate')[0].ok).toBe(true);
  });

  describe('Amazon', () => {
    const s = slot('amazon.dsp_olv.video_9x16');
    const good: FileInfo = {
      container: 'mp4', width: 1080, height: 1920, bytes: 5_000_000, durationMs: 15_000, videoCodec: 'h264', pixFmt: 'yuv420p',
      sar: '1:1', fps: 29.97, constantFps: true, videoKbps: 4500, hasAudio: true, audioCodec: 'aac', audioKbps: 192,
      audioSampleRateHz: 48000, audioChannels: 2, moovFirst: true, hasEditList: false,
    };

    it('passes a conforming file', () => {
      const bad = fileChecks({ slot: s, info: good }).filter((r) => !r.ok);
      expect(bad).toEqual([]);
    });

    it('fails 30 fps, 1.9 Mbps video and 128 kbps audio (the P0 spike numbers)', () => {
      const r = fileChecks({ slot: s, info: { ...good, fps: 30, videoKbps: 1938, audioKbps: 128 } });
      for (const c of ['fps', 'bitrate', 'audio']) expect(byRule(r, c)[0]).toMatchObject({ ok: false, level: 'error' });
    });

    it('fails a non-constant frame rate even at an allowed fps', () => {
      expect(byRule(fileChecks({ slot: s, info: { ...good, constantFps: false } }), 'fps')[0].ok).toBe(false);
    });

    it('a silent file stays an error for Amazon even when audio_policy is none', () => {
      const r = fileChecks({ slot: s, info: { ...good, hasAudio: false }, audio_policy: 'none' });
      expect(byRule(r, 'audio')[0]).toMatchObject({ ok: false, level: 'error' });
    });
  });

  describe('audio_policy none', () => {
    const s = slot('meta.ig_reels.video');
    const silent = buildFileInfo({ stderr: txt('silent.stderr.txt'), head: bin('noelst.mp4'), encodedCfr: true });

    it('audio_absent only runs when the policy is none', () => {
      expect(byRule(fileChecks({ slot: s, info: elst }), 'audio_absent')).toEqual([]);
      expect(byRule(fileChecks({ slot: s, info: elst, audio_policy: 'none' }), 'audio_absent')[0]).toMatchObject({ ok: false, level: 'warn' });
      expect(byRule(fileChecks({ slot: s, info: silent, audio_policy: 'none' }), 'audio_absent')[0].ok).toBe(true);
    });

    it('a silent file passes a warn-level audio rule only when the policy is none', () => {
      expect(byRule(fileChecks({ slot: s, info: silent, audio_policy: 'none' }), 'audio')[0].ok).toBe(true);
      expect(byRule(fileChecks({ slot: s, info: silent }), 'audio')[0].ok).toBe(false);
    });
  });

  it('fails closed on every rule when nothing was measured', () => {
    const s = slot('amazon.dsp_olv.video_16x9');
    const r = fileChecks({ slot: s, info: {}, audio_policy: 'none' });
    expect(r.length).toBeGreaterThan(5);
    for (const c of r) {
      expect(c.ok).toBe(false);
      expect(c.message).toMatch(/not measured/);
    }
  });

  it('checks image files: container, bytes, exact size', () => {
    const s = slot('tiktok.profile_image');
    const info = buildFileInfo({ stderr: txt('img.stderr.txt'), head: bin('img.png'), bytes: 2150 });
    const r = fileChecks({ slot: s, info });
    expect(byRule(r, 'container')[0].ok).toBe(true);
    expect(byRule(r, 'bytes')[0].ok).toBe(true);
    expect(byRule(r, 'size_exact')[0]).toMatchObject({ ok: false, level: 'error' });
    expect(byRule(r, 'ratio')[0].ok).toBe(false);
  });
});

// Real ffmpeg round trip. Skipped when no ffmpeg with libx264 is available (set FFMPEG_PATH to point at one).
const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
const hasX264 = (() => {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  return r.status === 0 && /libx264/.test(r.stdout);
})();

(hasX264 ? describe : describe.skip)('with local ffmpeg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v4-'));
  const make = (name: string, extra: string[]) => {
    const f = join(dir, name);
    const a = ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=96x160:r=30:d=1', '-f', 'lavfi', '-i', 'sine=d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', ...extra, f];
    expect(spawnSync(FFMPEG, a).status).toBe(0);
    return f;
  };

  it('detects the edit list a default encode writes, and its removal', () => {
    const withEl = make('a.mp4', ['-movflags', '+faststart']);
    const noEl = make('b.mp4', ['-movflags', '+faststart', '-use_editlist', '0']);
    expect(walkMp4(readFileSync(withEl)).hasEditList).toBe(true);
    expect(walkMp4(readFileSync(noEl)).hasEditList).toBe(false);
    const err = spawnSync(FFMPEG, ['-hide_banner', '-i', withEl], { encoding: 'utf8' }).stderr;
    expect(buildFileInfo({ stderr: err, head: readFileSync(withEl) })).toMatchObject({ width: 96, height: 160, sar: '1:1', hasAudio: true });
  });
});
