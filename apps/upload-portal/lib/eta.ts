/** Speed from a rolling window of cumulative bytes sent. Silent for the first `warmupMs`. */
export class RateTracker {
  private samples: { t: number; bytes: number }[] = [];

  constructor(
    private windowMs = 25_000,
    private warmupMs = 10_000
  ) {}

  reset(): void {
    this.samples = [];
  }

  sample(t: number, bytes: number): void {
    this.samples.push({ t, bytes });
    const cutoff = t - this.windowMs;
    // Keep one sample at or before the cutoff so the window is full-width.
    while (this.samples.length > 2 && this.samples[1].t <= cutoff) this.samples.shift();
  }

  /** Bytes per second, or null while warming up or when nothing has moved. */
  rate(): number | null {
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (!first || last.t - first.t < this.warmupMs) return null;
    const perSecond = ((last.bytes - first.bytes) / (last.t - first.t)) * 1000;
    return perSecond > 0 ? perSecond : null;
  }
}

export function secondsLeft(remainingBytes: number, bytesPerSecond: number | null): number | null {
  if (!bytesPerSecond) return null;
  return Math.max(0, remainingBytes) / bytesPerSecond;
}

export function formatTimeLeft(seconds: number | null): string {
  if (seconds === null) return 'calculating…';
  if (seconds < 45) return 'less than a minute left';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min left`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `about ${h} h left` : `about ${h} h ${m} min left`;
}

export function formatSpeed(bytesPerSecond: number | null): string {
  if (!bytesPerSecond) return '';
  const mb = bytesPerSecond / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB/s` : `${Math.round(bytesPerSecond / 1024)} KB/s`;
}
