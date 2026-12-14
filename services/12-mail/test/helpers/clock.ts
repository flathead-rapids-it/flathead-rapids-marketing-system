// A fake clock for the service's now() and today() (src/lib/clock.ts).
//   const clock = useFakeClock('2026-12-13T12:00:00Z');   // inside a describe; reset after each test
//   clock.advance(15 * 60_000);   clock.set('2026-12-14T00:00:00Z');
// Sleeps and timers are NOT faked. Code under test that waits must take its sleep as a parameter.
import { now, setClock } from '../../src/lib/clock';

export interface FakeClock {
  now(): Date;
  set(iso: string): void;
  advance(ms: number): void;
}

export function useFakeClock(startIso = '2026-12-13T12:00:00Z'): FakeClock {
  let t = Date.parse(startIso);
  const clock: FakeClock = {
    now: () => new Date(t),
    set: (iso) => { t = Date.parse(iso); },
    advance: (ms) => { t += ms; },
  };
  beforeEach(() => { t = Date.parse(startIso); setClock(() => new Date(t)); });
  afterEach(() => setClock(null));
  return clock;
}

export { now };
