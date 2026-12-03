// Preview clock. The audio is the master clock and is never re-seeked while playing; the picture follows it.
// Design: .review/reels-ux-redesign.md section D3. Reel time is in ms from the first frame of the Reel.
// Song file time = Reel time + songOffsetMs (the "Song starts at" field; a negative offset delays the song).

export const FPS = 30;

// ---------- Pure math (tested) ----------

/** Where to start a song source for a Reel position: wait `delaySec` first (song not due yet), then play from `offsetSec` of the file. */
export function audioStart(reelMs: number, songOffsetMs: number): { delaySec: number; offsetSec: number } {
  const fileMs = reelMs + songOffsetMs;
  return fileMs >= 0 ? { delaySec: 0, offsetSec: fileMs / 1000 } : { delaySec: -fileMs / 1000, offsetSec: 0 };
}

/** The audio context's time right now, as heard. `getOutputTimestamp` pairs a context time with a performance.now() time. Some browsers answer 0: then use currentTime minus the output latency. */
export function contextNow(ts: { contextTime?: number; performanceTime?: number }, perfNowMs: number, currentTime: number, latencySec: number): number {
  if (ts.contextTime && ts.performanceTime) return ts.contextTime + (perfNowMs - ts.performanceTime) / 1000;
  return Math.max(0, currentTime - latencySec);
}

/** Reel time from the context time at which playback began (`startCtx`, from `fromReelMs`). */
export const reelMsAt = (ctxNowSec: number, startCtxSec: number, fromReelMs: number): number => fromReelMs + (ctxNowSec - startCtxSec) * 1000;

/** Output frame for a Reel time. Clamped to the Reel, so the last frame holds at the end. */
export const frameForMs = (ms: number, totalFrames: number, fps = FPS): number => Math.min(Math.max(Math.round((ms * fps) / 1000), 0), Math.max(0, totalFrames - 1));

export const totalMsOf = (totalFrames: number, fps = FPS): number => (totalFrames * 1000) / fps;

/**
 * Moves the picture clock toward the audio clock without a jump (used when only an <audio> element's currentTime is available).
 * Exponential smoothing with time constant `tauMs`; a gap over `snapMs` (a seek, a stall) snaps.
 */
export function smoothToward(shown: number, target: number, dtMs: number, tauMs = 150, snapMs = 400): number {
  if (Math.abs(target - shown) > snapMs) return target;
  return shown + (target - shown) * (1 - Math.exp(-Math.max(0, dtMs) / tauMs));
}

// ---------- Clocks (browser) ----------

export interface PreviewClock {
  readonly kind: 'buffer' | 'element' | 'silent';
  /** Start (or restart, for a scrub) playing from a Reel position. Stops any current playback first. Call from a user tap the first time. */
  start(reelMs: number): Promise<void>;
  stop(): void;
  /** Reel time now. While stopped it returns the position where it stopped. */
  now(): number;
  dispose(): void;
}

/** No music: a wall clock. */
export function silentClock(perfNow: () => number = () => performance.now()): PreviewClock {
  let running = false;
  let from = 0;
  let began = 0;
  return {
    kind: 'silent',
    async start(ms) { from = ms; began = perfNow(); running = true; },
    stop() { if (running) from = from + perfNow() - began; running = false; },
    now: () => (running ? from + perfNow() - began : from),
    dispose() { running = false; },
  };
}

/** Music as a decoded AudioBuffer, played by a source node. Scrub = stop the node and start a new one. */
export function bufferClock(ctx: AudioContext, buffer: AudioBuffer, songOffsetMs: number, volume = 1): PreviewClock {
  let node: AudioBufferSourceNode | null = null;
  let running = false;
  let from = 0;
  let startCtx = 0;
  const gain = ctx.createGain();
  gain.gain.value = volume;
  gain.connect(ctx.destination);
  const nowCtx = () => contextNow(ctx.getOutputTimestamp?.() ?? {}, performance.now(), ctx.currentTime, (ctx.outputLatency || 0) || ctx.baseLatency || 0);
  const halt = () => {
    if (node) { node.onended = null; try { node.stop(); } catch { /* already stopped */ } node.disconnect(); node = null; }
  };
  return {
    kind: 'buffer',
    async start(ms) {
      halt();
      if (ctx.state !== 'running') await ctx.resume();
      const { delaySec, offsetSec } = audioStart(ms, songOffsetMs);
      from = ms;
      // The picture clock counts from `when`, the moment the first audio sample is due, not from now.
      const when = ctx.currentTime + 0.02 + delaySec;
      startCtx = when - delaySec;
      if (offsetSec < buffer.duration) {
        node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(gain);
        node.start(when, offsetSec);
      }
      running = true;
    },
    stop() {
      if (running) from = reelMsAt(nowCtx(), startCtx, from);
      running = false;
      halt();
    },
    now: () => (running ? reelMsAt(nowCtx(), startCtx, from) : from),
    dispose() { halt(); running = false; gain.disconnect(); },
  };
}

/**
 * Fallback when the song cannot be decoded (no CORS): an <audio> element. Its currentTime is the master; it is never seeked while playing.
 * The picture clock is smoothed toward it. A start() call (scrub) is the only seek.
 */
export function elementClock(audio: HTMLAudioElement, songOffsetMs: number, perfNow: () => number = () => performance.now()): PreviewClock {
  let running = false;
  let from = 0;
  let began = 0;
  let shown = 0;
  let last = 0;
  const raw = () => audio.currentTime * 1000 - songOffsetMs;
  return {
    kind: 'element',
    async start(ms) {
      audio.pause();
      from = ms;
      shown = ms;
      began = last = perfNow();
      running = true;
      const { delaySec, offsetSec } = audioStart(ms, songOffsetMs);
      audio.currentTime = offsetSec;
      if (delaySec > 0) await new Promise((r) => setTimeout(r, delaySec * 1000));
      if (running) await audio.play();
    },
    stop() {
      if (running) from = shown;
      running = false;
      audio.pause();
    },
    now() {
      if (!running) return from;
      const t = perfNow();
      // Before the audio has really begun (loading, or the song is delayed) the wall clock leads; afterwards the audio does.
      const target = audio.paused || audio.currentTime === 0 ? from + t - began : raw();
      shown = smoothToward(shown, target, t - last);
      last = t;
      return shown;
    },
    dispose() { running = false; audio.pause(); },
  };
}

/** Fetches and decodes the song. Throws when the fetch is refused (CORS) or the bytes do not decode; the caller then uses elementClock. */
export async function decodeSong(ctx: BaseAudioContext, url: string, signal?: AbortSignal): Promise<AudioBuffer> {
  const res = await fetch(url, { mode: 'cors', signal });
  if (!res.ok) throw new Error(`song fetch failed: ${res.status}`);
  return ctx.decodeAudioData(await res.arrayBuffer());
}
