import { createElement } from 'react';
import { LayoutRows, MessageRows } from '../components/mail/TemplatesPage';
import { LintPanel, PreviewFrame } from '../components/mail/parts';
import { contentBody, lintSummary, namesFor, needsApproval, slotField, slotNames, type ContentVersion } from '../lib/mail-api';
import { html, ID, lint, tpl } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['templates', '../app/mail/templates/page', 'Loading layouts'],
    ['templates/edit', '../app/mail/templates/edit/page', 'Loading this layout'],
    ['messages/edit', '../app/mail/messages/edit/page', 'Loading this message'],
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

describe('templates and messages', () => {
  it('finds the slots of a layout and turns them into fields', () => {
    const mjml = '<mj-text>{{slot:headline}}</mj-text>{{slot_p:body}}{{slot:headline}}{{slot:subject}}{{slot:button_url}}';
    expect(slotNames(mjml)).toEqual(['headline', 'body', 'button_url']);
    expect(slotField('body')).toMatchObject({ multiline: true, type: 'text', label: 'Body' });
    expect(slotField('button_url')).toMatchObject({ multiline: false, type: 'url', label: 'Button url' });
  });
  it('sends every slot, empty ones too, and uses saved slot names when no layout is open', () => {
    expect(contentBody({ subject: 'S', preheader: 'P', slots: { a: 'x' }, names: ['a', 'b'] })).toEqual({ subject: 'S', preheader: 'P', slots: { a: 'x', b: '' } });
    const saved = { body: { slots: { headline: 'h', body: 'b' } } } as unknown as ContentVersion;
    expect(namesFor(null, saved)).toEqual(['headline', 'body']);
    expect(namesFor('{{slot:one}}', saved)).toEqual(['one']);
  });
  it('says a service layout waits for an admin until it is approved', () => {
    expect(needsApproval(tpl)).toBe(true);
    expect(needsApproval({ ...tpl, approved_by: 'x' })).toBe(false);
    expect(needsApproval({ ...tpl, kind: 'marketing' })).toBe(false);
    const out = html(createElement(LayoutRows, { rows: [tpl] }));
    expect(out).toContain('Waiting for an admin');
    expect(out).toContain('Copy Layout ID');
    expect(out).toContain('/mail/templates/edit/?id=');
  });
  it('lists messages with an ID and a link', () => {
    const out = html(createElement(MessageRows, { rows: [{ id: ID, name: 'December news', archived: false, current_version: 0, created_by: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }] }));
    expect(out).toContain('December news');
    expect(out).toContain('Nothing saved yet');
    expect(out).toContain('Copy Message ID');
  });
  it('shows lint problems as "Fix" and tips as "Tip", and says a message with problems cannot be sent', () => {
    expect(lintSummary(lint)).toBe('1 problem to fix');
    expect(lintSummary({ ...lint, ok: true, errors: [] })).toBe('Ready, with 1 tip');
    const out = html(createElement(LintPanel, { lint }));
    expect(out).toContain('Fix: </span>Add a subject.');
    expect(out).toContain('Tip: </span>The subject is long.');
    expect(out).toContain('cannot be sent');
  });
  it('draws the preview in a frame that runs no scripts', () => {
    const out = html(createElement(PreviewFrame, { html: '<p>Hi</p>', size: 'phone' }));
    expect(out).toContain('sandbox=""');
    expect(out).toContain('max-width:390px');
  });
});
