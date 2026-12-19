import { readFileSync } from 'fs';
import { join } from 'path';
import type { CatalogRow } from '../lib/api';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MusicRow } from '../components/MusicRow';
import Wait from '../components/Wait';
import { bpmLabel, filterActive, filterCatalog, filterView, moodLabel, trackInfo } from '../lib/music-filter';

const row = (o: Partial<CatalogRow> = {}): CatalogRow => ({
  audio_id: '1', title: 'Go Go', artist: 'Dhruv', duration_ms: 100000, bpm: '128.40', bpm_person: null, half_double_risk: false,
  energy_mean: 70, energy_p90: 85, onset_density: '5.20', confidence_label: 'good', mood_tag: null, ...o,
});

describe('trackInfo', () => {
  it('reads NUMERIC text, labels the BPM as auto and the rule mood as unchecked', () => {
    const i = trackInfo(row());
    expect(i.bpm).toBe(128.4);
    expect(bpmLabel(i)).toBe('BPM 128 (auto)');
    expect(i.mood).toBe('hype');
    expect(moodLabel(i)).toBe('Hype (unchecked)');
  });

  it('a half/double doubt shows "unsure" and the mood is not offered', () => {
    const i = trackInfo(row({ half_double_risk: true }));
    expect(bpmLabel(i)).toBe('BPM 128 (unsure)');
    expect(i.mood).toBe('unsure');
    expect(moodLabel(i)).toBe('Not sure');
  });

  it('two finders that agree: one folded number, mood offered', () => {
    const i = trackInfo(row({ bpm: 64, bpm_second: 129.2, bpm_agree: true, half_double_risk: true }));
    expect(i.bpm).toBe(128);
    expect(bpmLabel(i)).toBe('BPM 128 (2 finders agree)');
    expect(i.mood).toBe('hype'); // the old half/double doubt is settled by the second finder
  });

  it('finders that disagree: a BPM range, no mood, still "unchecked"', () => {
    const i = trackInfo(row({ bpm: 93.67, bpm_second: 142.86, bpm_agree: false }));
    expect(bpmLabel(i)).toBe('BPM 94 to 143 (finders differ)');
    expect(i.mood).toBe('unsure');
    expect(moodLabel(i)).toBe('Not sure (unchecked)');
  });

  it('a range matches a tempo band when it touches it, and a mood chip never', () => {
    const rows = [row({ audio_id: 'r', bpm: 93.67, bpm_second: 142.86, bpm_agree: false })];
    const ids = (f: Parameters<typeof filterCatalog>[1]) => filterCatalog(rows, f, '').map((x) => x.audio_id);
    expect(ids({ mood: null, band: 'slow' })).toEqual(['r']);
    expect(ids({ mood: null, band: 'mid' })).toEqual(['r']);
    expect(ids({ mood: null, band: 'fast' })).toEqual(['r']);
    expect(ids({ mood: 'hype', band: null })).toEqual([]);
  });

  it('a person BPM is shown as given (not folded), marked checked, and clears the doubt', () => {
    const i = trackInfo(row({ bpm: '140', bpm_person: '64', half_double_risk: true, energy_mean: 30, onset_density: 1.2 }));
    expect(i.bpm).toBe(64);
    expect(bpmLabel(i)).toBe('BPM 64 (checked)');
    expect(i.mood).toBe('calm');
  });

  it('a person mood is not "unchecked"; an old row without numbers has no BPM label', () => {
    expect(moodLabel(trackInfo(row({ mood_tag: 'calm' })))).toBe('Calm');
    const old = trackInfo(row({ bpm: null, energy_mean: null, energy_p90: null, onset_density: null }));
    expect(bpmLabel(old)).toBe('');
    expect(old.mood).toBe('unsure');
  });

  it('folds the analyzer BPM into 80-160', () => {
    expect(trackInfo(row({ bpm: 64 })).bpm).toBe(128);
  });
});

describe('filterCatalog', () => {
  const rows = [
    row({ audio_id: '1', title: 'Fast one' }),
    row({ audio_id: '2', title: 'Slow one', bpm: 90, energy_mean: 40, onset_density: 1, energy_p90: 50 }),
    row({ audio_id: '3', title: 'Doubtful', half_double_risk: true }),
  ];
  const ids = (f: Parameters<typeof filterCatalog>[1], q = '') => filterCatalog(rows, f, q).map((r) => r.audio_id);

  it('no filter keeps everything; filterActive says so', () => {
    expect(filterActive({ mood: null, band: null })).toBe(false);
    expect(ids({ mood: null, band: null })).toEqual(['1', '2', '3']);
  });
  it('by mood, by tempo band, and by text', () => {
    expect(ids({ mood: 'hype', band: null })).toEqual(['1']);
    expect(ids({ mood: 'calm', band: null })).toEqual(['2']);
    expect(ids({ mood: null, band: 'slow' })).toEqual(['2']);
    expect(ids({ mood: null, band: 'fast' })).toEqual(['1', '3']);
    expect(ids({ mood: null, band: null }, 'doubt')).toEqual(['3']);
  });
  it('a track with an unsure mood never matches a mood chip', () => {
    for (const m of ['calm', 'steady', 'upbeat', 'hype'] as const) expect(ids({ mood: m, band: null })).not.toContain('3');
  });
});

describe('MusicFilters', () => {
  const src = readFileSync(join(__dirname, '..', 'components/MusicFilters.tsx'), 'utf8');
  it('chips are 44 px tall toggles', () => {
    expect(src).toContain('min-h-11');
    expect(src).toContain('aria-pressed');
  });
  it('the picker shows the unchecked note and asks Meta for a fresh link, never stores one', () => {
    const p = ['MusicPickerBody.tsx', 'MusicRow.tsx'].map((f) => readFileSync(join(__dirname, '..', 'components', f), 'utf8')).join('\n');
    expect(p).toContain('MOOD_RULE_CHECKED');
    expect(p).toContain('api.audioTrack(');
  });
});

describe('filterView', () => {
  it('never says "no match" before the catalog loaded or after it failed', () => {
    expect(filterView('loading', 0)).toBe('loading');
    expect(filterView('failed', 0)).toBe('failed');
    expect(filterView('ready', 0)).toBe('empty');
    expect(filterView('ready', 3)).toBe('list');
  });
});

describe('MusicRow busy and error', () => {
  const t = { audio_id: 'a1', title: 'Go', artist: 'B', duration_ms: 1000, preview_url: null, cover_url: null } as never;
  const base = { t, on: false, picked: false, onToggle: () => {}, onPick: () => {} };
  it('Use shows a spinner and Loading while the link loads, and both buttons are disabled', () => {
    const html = renderToStaticMarkup(createElement(MusicRow, { ...base, busy: true, busyKind: 'use' }));
    expect(html).toContain('Loading…');
    expect(html).toContain('aria-busy="true"');
    expect((html.match(/disabled=""/g) ?? []).length).toBe(2);
  });
  it('disabled (caller saving) blocks both buttons; an error shows inside the row', () => {
    const html = renderToStaticMarkup(createElement(MusicRow, { ...base, disabled: true, error: 'Nope' }));
    expect((html.match(/disabled=""/g) ?? []).length).toBe(2);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Nope');
  });
});

describe('Wait reserve', () => {
  it('idle renders nothing by default and a 48 px spacer with reserve', () => {
    expect(renderToStaticMarkup(createElement(Wait, { active: false, message: 'x' }))).toBe('');
    expect(renderToStaticMarkup(createElement(Wait, { active: false, message: 'x', reserve: true }))).toContain('min-h-[4.5rem]');
  });
});
