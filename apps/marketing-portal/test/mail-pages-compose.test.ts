import { createElement } from 'react';
import { Counts, Stepper } from '../components/mail/SendWizard';
import { audText, firstMissing, parseAud, parseStep } from '../lib/mail-api';
import { html, ID } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['sends/new', '../app/mail/sends/new/page', 'Kind of mail'],
  ];
  it.each(pages)('%s renders a heading, a Copy link button and a wait notice', (_n, path, text) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toMatch(/<h1[^>]*>/);
    expect(out).toContain('Copy link');
    expect(out).toContain(text);
  });
});

describe('send wizard rules', () => {
  it('sends a person back to the first step that lacks a choice', () => {
    const aud = { kind: 'group' as const, id: ID };
    expect(firstMissing({ type: null, content: null, sender: null, aud: null })).toBe('type');
    expect(firstMissing({ type: 'marketing', content: ID, sender: null, aud: null })).toBe('message');
    expect(firstMissing({ type: 'marketing', content: ID, sender: ID, aud: null })).toBe('audience');
    expect(firstMissing({ type: 'guaranteed', content: ID, sender: ID, aud })).toBe('name');
    expect(parseStep('nonsense')).toBe('type');
  });
  it('reads and writes the audience choice in the address', () => {
    expect(parseAud(`group:${ID}`)).toEqual({ kind: 'group', id: ID });
    expect(parseAud('group:not-an-id')).toBeNull();
    expect(parseAud(`other:${ID}`)).toBeNull();
    expect(audText({ kind: 'segment', id: ID })).toBe(`segment:${ID}`);
  });
  it('explains the one-mail-per-address rule next to the live count', () => {
    const out = html(createElement(Counts, { p: { counts: { addresses_to_mail: 412, addresses_skipped: 9, subjects: 380, players_reached: 300 }, empty: false, warnings: [], suppression_checked: true, as_of: '2026-12-14' } }));
    expect(out).toContain('412');
    expect(out).toContain('Each email address gets one mail');
    expect(html(createElement(Counts, { p: { counts: {}, empty: true, warnings: [], suppression_checked: false, as_of: 'x' } }))).toContain('Nobody would get mail');
  });
  it('marks the current step', () => {
    expect(html(createElement(Stepper, { step: 'audience' }))).toContain('aria-current="step"');
  });
});
