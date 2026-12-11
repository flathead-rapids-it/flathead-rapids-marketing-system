import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AudienceCard } from '../components/measure/AudienceSection';
import { helpFor } from '../lib/glossary';
import type { AudienceRow, Scope } from '../lib/measure';

const reach: Scope = { value: 400, availability: 'ok', n_ok: 1, n_na: 0, n_pending: 0, as_of: '2026-12-10', basis: 'window_7d' };
const ig: AudienceRow = {
  platform: 'instagram', window: 7, reach, followers: { value: 2000, as_of: '2026-12-11' }, reach_rate: 20,
  split: { followers: 100, new_people: 300, unknown: 0, share_followers: 25, share_new_people: 75, as_of: '2026-12-10' }, split_reason: null,
};
const fb: AudienceRow = { ...ig, platform: 'facebook', reach_rate: 15, split: null, split_reason: 'facebook_views_only' };

describe('who we reached', () => {
  it('Instagram shows Followers and New people with their numbers, the reach rate and an info icon', () => {
    const html = renderToStaticMarkup(createElement(AudienceCard, { a: ig }));
    expect(html).toContain('Followers / New people');
    expect(html).toContain('New people');
    expect(html).toContain('Followers reached');
    expect(html).toContain('(25%)');
    expect(html).toContain('(75%)');
    expect(html).toContain('20%');
    expect(html).toContain('last 7 days, to Dec 10');
    expect(html).toContain('aria-label="About Followers / New people"');
    expect(html).toContain('break-words');
  });
  it('Facebook says its split is for views only and shows no bar', () => {
    const html = renderToStaticMarkup(createElement(AudienceCard, { a: fb }));
    expect(html).toContain('views only');
    expect(html).not.toContain('role="img"');
  });
  it('a missing number is a dash with a reason, never 0', () => {
    const html = renderToStaticMarkup(createElement(AudienceCard, { a: { ...ig, followers: null, reach_rate: null, split: null, split_reason: 'no_data', reach: { ...reach, value: null, availability: 'na' } } }));
    expect(html).toContain('—');
    expect(html).toContain('Needs both reach and followers');
    expect(html).not.toContain('>0<');
  });
  it('the glossary explains meaning, why it matters and how to influence it', () => {
    for (const id of ['reach_split', 'reach_rate']) {
      const h = helpFor(id)!;
      expect(h.means.length).toBeGreaterThan(20);
      expect(h.matters.length).toBeGreaterThan(20);
      expect(h.influence.length).toBeGreaterThan(20);
    }
  });
});
