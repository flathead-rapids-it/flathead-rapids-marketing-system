// Open and click tracking, mail side: the unsubscribe link is never rewritten, and nothing changes while tracking is off.
import { buildMail, keepLinkPlain, type RenderedContent, type SendLike, type SenderRow } from '../../src/lib/send-message';
import { renderEmail } from '../../src/lib/render';
import { STARTERS } from '../../src/templates/starters';

const CONTENT = {
  subject: 'Fall registration is open', preheader: 'Sign up before the first of September and pick your practice night.',
  slots: {
    headline: 'Fall registration is open', intro: 'Sign-ups close soon.', body: 'First line.', image_url: 'https://example.org/team.jpg', image_alt: 'The U10 team after a game',
    button_text: 'Register now', button_url: 'https://example.org/register', event_when: 'Saturday', event_where: 'Field 3', signoff: 'See you', change_summary: 'Moved.', new_time: 'Tuesday',
  },
};
const SENDER: SenderRow = { id: 's', kind: 'marketing', channel: 'email', from_address: 'news@example.test', display_name: 'Rapids', reply_to: null, active: true };
process.env.MAIL_TOKEN_KEY = JSON.stringify({ kid: 'k1', key: 'test-key-not-a-secret' });
const ENV = { MAIL_PUBLIC_BASE_URL: 'https://upload.flatheadrapids.com' } as NodeJS.ProcessEnv;
const CP = '11111111-1111-4111-8111-111111111111';

async function mail(env: NodeJS.ProcessEnv, key = 'newsletter') {
  const s = STARTERS.find((x) => x.key === key)!;
  const c: RenderedContent = { rendered: await renderEmail(s.mjml, CONTENT), subject: CONTENT.subject, kind: 'marketing' };
  const send: SendLike = { id: 'x', type: 'marketing', sender_id: 's', content_version_id: 'c', email_template_version_id: 't', subject: CONTENT.subject };
  return buildMail(send, SENDER, c, { to: 'a@example.test', first_name: 'Jane', players: [], contactPointId: CP, sendId: null, recipientId: null }, { env });
}
const anchors = (html: string) => html.match(/<a\b[^>]*>/gi) ?? [];

describe('unsubscribe link and click tracking', () => {
  it('with tracking on, only the unsubscribe link gets ses:no-track; other links and both headers are untouched', async () => {
    const m = await mail({ ...ENV, MAIL_TRACKING: '1' });
    const unsub = anchors(m.html).filter((a) => a.includes('/unsubscribe/?t='));
    expect(unsub.length).toBeGreaterThan(0);
    for (const a of unsub) expect(a).toContain('ses:no-track');
    const others = anchors(m.html).filter((a) => !a.includes('/unsubscribe/?t='));
    expect(others.length).toBeGreaterThan(0);
    for (const a of others) expect(a).not.toContain('ses:no-track');
    // The address itself is exactly the signed one, and the headers point at the club's own host.
    expect(m.html).toMatch(/href="https:\/\/upload\.flatheadrapids\.com\/unsubscribe\/\?t=[\w.-]+"/);
    expect(m.headers!['List-Unsubscribe']).toMatch(/^<https:\/\/upload\.flatheadrapids\.com\/mail\/v1\/public\/unsubscribe\/[\w.-]+>$/);
    expect(m.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('with tracking off (the default), the mail has no ses: attribute at all', async () => {
    for (const env of [ENV, { ...ENV, MAIL_TRACKING: '0' }]) expect((await mail(env)).html).not.toContain('ses:');
  });

  it('keepLinkPlain is exact: another link with the same start, and a link already marked, stay as they are', () => {
    const u = 'https://x.example/unsubscribe/?t=abc';
    const html = `<a href="${u}">a</a><a href="${u}x">b</a><a ses:no-track href="${u}">c</a><a style="x" href="${u}">d</a>`;
    expect(keepLinkPlain(html, u)).toBe(`<a ses:no-track href="${u}">a</a><a href="${u}x">b</a><a ses:no-track href="${u}">c</a><a ses:no-track style="x" href="${u}">d</a>`);
  });
});
