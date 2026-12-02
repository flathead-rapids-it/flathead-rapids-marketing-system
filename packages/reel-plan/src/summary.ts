import type { BeatGrid } from './types.js';

export interface BeatSummary {
  schema: 'beat-summary/1';
  audio_id: string | null;
  bpm: number;
  beats_per_bar: number;
  confidence: { label: string; overall: number; half_double_risk: boolean };
  analyzed_s: number;
  bars: number;
  sections: { start_ms: number; end_ms: number; energy: string }[];
  drops: { t_ms: number; kind: string; strength: number }[];
  /** One line for people and screen readers, e.g. "99 BPM, beat match good, 3 sections, one drop at 0:18". */
  text: string;
}

const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;

/** The compact grid an agent reads instead of the arrays (about 1 KB). */
export function summarizeGrid(g: BeatGrid): BeatSummary {
  const drops = g.drops.filter((d) => d.kind === 'drop');
  const n = (k: number, one: string, many: string) => (k === 1 ? `one ${one}` : `${k} ${many}`);
  const parts = [`${Math.round(g.bpm)} BPM`, `beat match ${g.confidence.label}`, n(g.sections.length, 'section', 'sections')];
  if (drops.length) parts.push(`${n(drops.length, 'drop', 'drops')} at ${drops.map((d) => clock(d.t_ms)).join(', ')}`);
  return {
    schema: 'beat-summary/1',
    audio_id: g.audio_id ?? null,
    bpm: g.bpm,
    beats_per_bar: g.beats_per_bar ?? 4,
    confidence: { label: g.confidence.label, overall: g.confidence.overall, half_double_risk: g.confidence.half_double_risk },
    analyzed_s: Math.round(g.analyzed_to_ms / 1000),
    bars: g.downbeats.length,
    sections: g.sections.map((s) => ({ start_ms: s.start_ms, end_ms: s.end_ms, energy: s.energy })),
    drops: g.drops.map((d) => ({ t_ms: d.t_ms, kind: d.kind, strength: d.strength })),
    text: parts.join(', '),
  };
}
