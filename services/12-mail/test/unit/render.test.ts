// M6 render tests: a snapshot of every starter, merge-tag fallback, footer present or absent, size limit.
import fs from 'node:fs';
import path from 'node:path';
import { lintEmail } from '../../src/lib/lint';
import { fillMerge, fillSlots, joinNames } from '../../src/lib/merge';
import { forRecipient, renderEmail, sampleContent } from '../../src/lib/render';
import { STARTERS } from '../../src/templates/starters';
import { STARTER_MJML } from '../../src/templates/starters.generated';

const FULL = {
  subject: 'Fall registration is open',
  preheader: 'Sign up before the first of September and pick your practice night.',
  slots: {
    headline: 'Fall registration is open', intro: 'Sign-ups close soon.', body: 'First line.\n\nSecond paragraph with <b>tags</b> & an ampersand.',
    image_url: 'https://example.org/team.jpg', image_alt: 'The U10 team after a game', button_text: 'Register now', button_url: 'https://example.org/register',
    who_to_ask: 'Questions? Ask {{coach_name}}.', event_when: 'Saturday, 10:00 AM', event_where: 'Field 3', signoff: 'See you at the field,\nThe club', change_summary: 'Practice moved.', new_time: 'Tuesday 6 PM, Field 2',
  },
};
const lintOf = async (key: string, content = FULL) => {
  const s = STARTERS.find((x) => x.key === key)!;
  const r = await renderEmail(s.mjml, content);
  return { r, lint: lintEmail({ kind: s.kind, ...content, mjml: r.mjml, html: r.html, text: r.text }) };
};

describe('starter templates', () => {
  it('src/templates/starters.generated.ts matches the .mjml files (run npm run gen:starters)', () => {
    const dir = path.join(__dirname, '../../src/templates');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mjml'))) {
      expect(STARTER_MJML[f.replace(/\.mjml$/, '')]).toBe(fs.readFileSync(path.join(dir, f), 'utf8'));
    }
    expect(Object.keys(STARTER_MJML).sort()).toEqual(STARTERS.map((s) => s.key).sort());
  });

  describe.each(STARTERS.map((s) => [s.key, s] as const))('%s', (key, s) => {
    it('renders to a stable HTML and text (snapshot)', async () => {
      const r = await renderEmail(s.mjml, FULL);
      expect(r.html).toMatchSnapshot('html');
      expect(r.text).toMatchSnapshot('text');
    });

    it('has no lint errors and no warnings with full content', async () => {
      const { lint } = await lintOf(key);
      expect(lint.errors).toEqual([]);
      expect(lint.warnings).toEqual([]);
    });

    it('is mobile first, 600 px wide, accessible and dark-mode safe', async () => {
      const { r } = await lintOf(key);
      expect(r.html).toMatch(/<html lang="en" dir="ltr"/);
      expect(r.html).toMatch(/name="color-scheme" content="light dark"/);
      expect(r.html).toMatch(/prefers-color-scheme: dark/);
      expect(r.html).toMatch(/width:600px/);
      expect(r.html).toMatch(/@media only screen and \(min-width:480px\)/); // stacks below 480 px
      expect(r.html).toMatch(/role="presentation"/);
      expect(r.html.match(/<h1\b/g)).toHaveLength(1);
      expect(r.html).not.toMatch(/position\s*:\s*(absolute|fixed)|display\s*:\s*(flex|grid)/);
      expect(r.html).not.toMatch(/reply to this e-?mail|consent/i);
      expect(r.bytes).toBeLessThan(30 * 1024);
    });

    it('has a preheader as hidden first text, and a plain-text part with links written out', async () => {
      const { r } = await lintOf(key);
      expect(r.html).toContain(FULL.preheader);
      expect(r.text).not.toContain(FULL.preheader);
      expect(r.text).toMatch(/\((https:\/\/example\.org\/register|\{\{unsubscribe_url\}\})\)/);
      expect(r.text).not.toMatch(/<p|<div|&nbsp;|&amp;/);
    });
  });

  it('marketing starters have the footer: club name, postal address and the opt-out link placeholder', async () => {
    for (const s of STARTERS.filter((x) => x.kind === 'marketing')) {
      const { r } = await lintOf(s.key);
      expect(r.html).toContain('Flathead Rapids Youth Soccer');
      expect(r.html).toContain('PO Box 2336, Columbia Falls, MT 59912');
      expect(r.html).toMatch(/href="\{\{unsubscribe_url\}\}"/);
      expect(r.text).toContain('PO Box 2336, Columbia Falls, MT 59912');
      expect(r.text).toContain('{{unsubscribe_url}}');
    }
  });

  it('the guaranteed starter has no opt-out link and no unsubscribe words', async () => {
    const { r, lint } = await lintOf('schedule-change');
    expect(r.html).not.toMatch(/unsubscribe/i);
    expect(r.text).not.toMatch(/unsubscribe/i);
    expect(lint.errors).toEqual([]);
  });

  it('no starter says "contact us" or "reply to this email"', async () => {
    for (const s of STARTERS) expect(s.mjml).not.toMatch(/contact us|reply to this/i);
  });
});

describe('merge tags', () => {
  it('{{first_name|there}} falls back when there is no first name', async () => {
    const { r } = await lintOf('newsletter');
    expect(forRecipient(r, 'x', { first_name: '' }).html).toContain('Hi there,');
    expect(forRecipient(r, 'x', {}).text).toContain('Hi there,');
    expect(forRecipient(r, 'x', { first_name: 'Riley' }).html).toContain('Hi Riley,');
    expect(forRecipient(r, 'x', { 'first_name': '  ' }).text).toContain('Hi there,');
  });

  it('fills {{player_first_names}} and escapes values in HTML but not in the text part', () => {
    expect(fillMerge('Hi {{player_first_names}}', { player_first_names: joinNames(['Joey', 'Jo']) }, true)).toBe('Hi Joey and Jo');
    expect(joinNames(['Joey', 'Jo', 'Jane'])).toBe('Joey, Jo and Jane');
    expect(fillMerge('<p>{{coach_name}}</p>', { coach_name: 'A <b> & "C"' }, true)).toBe('<p>A &lt;b&gt; &amp; &quot;C&quot;</p>');
    expect(fillMerge('{{coach_name}}', { coach_name: 'A & B' }, false)).toBe('A & B');
  });

  it('a value that looks like a tag is not expanded again, and unknown tags are left alone', () => {
    expect(fillMerge('{{first_name}} {{nope}}', { 'first_name': '{{coach_name}}', coach_name: 'X' }, false)).toBe('{{coach_name}} {{nope}}');
  });

  it('the "who to ask" line shows only for a recipient with a coach', async () => {
    const { r } = await lintOf('newsletter');
    expect(r.html).toMatch(/\[\[ifmerge:coach_name\]\]/); // still conditional until a recipient is filled
    const withCoach = forRecipient(r, 'x', { coach_name: 'Robin' });
    expect(withCoach.html).toContain('Questions? Ask Robin.');
    expect(withCoach.text).toContain('Questions? Ask Robin.');
    const without = forRecipient(r, 'x', { coach_name: '' });
    expect(without.html).not.toContain('Questions?');
    expect(without.text).not.toContain('Questions?');
    expect(without.html + without.text).not.toMatch(/\[\[|\{\{coach_name/);
  });

  it('a content with no who_to_ask text has no such line for anyone', async () => {
    const { r } = await lintOf('newsletter', { ...FULL, slots: { ...FULL.slots, who_to_ask: '' } });
    expect(forRecipient(r, 'x', { coach_name: 'Robin' }).html).not.toContain('Questions?');
  });

  it('fills the opt-out link per recipient', async () => {
    const { r } = await lintOf('newsletter');
    const out = forRecipient(r, 'x', { unsubscribe_url: 'https://example.org/u?t=a&b=c' });
    expect(out.html).toContain('href="https://example.org/u?t=a&amp;b=c"');
    expect(out.html).not.toContain('{{unsubscribe_url}}');
  });
});

describe('slots', () => {
  it('escapes text, turns blank lines into paragraphs, and drops [[if]] blocks whose slot is empty', () => {
    expect(fillSlots('{{slot:a}}|{{slot_p:b}}|[[if:c]]yes[[/if:c]]|[[if:d]]no[[/if:d]]', { a: '<i>&', b: 'x\n\ny\nz', c: 'on', d: ' ' }))
      .toBe('&lt;i&gt;&amp;|x</p><p style="margin:8px 0">y<br/>z|yes|');
  });
  it('a slot value cannot inject MJML or a slot of its own', async () => {
    const s = STARTERS[0];
    const r = await renderEmail(s.mjml, { ...FULL, slots: { ...FULL.slots, headline: '</mj-text><mj-raw><script>x</script></mj-raw> {{slot:body}}' } });
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('{{slot:body}}'); // shown as text, and the lint reports it
  });
});

describe('size and broken MJML', () => {
  it('lint fails when the HTML passes 90 KB', async () => {
    const s = STARTERS.find((x) => x.key === 'plain-letter')!;
    const big = 'word '.repeat(30000);
    const { r, lint } = await (async () => {
      const content = { ...FULL, slots: { ...FULL.slots, body: big } };
      const rr = await renderEmail(s.mjml, content);
      return { r: rr, lint: lintEmail({ kind: s.kind, ...content, mjml: rr.mjml, html: rr.html, text: rr.text }) };
    })();
    expect(r.bytes).toBeGreaterThan(90 * 1024);
    expect(lint.errors.map((e) => e.code)).toContain('HTML_TOO_LARGE');
  });

  it('a starter with sample content is far below the limit', async () => {
    for (const s of STARTERS) expect((await renderEmail(s.mjml, sampleContent(s.mjml))).bytes).toBeLessThan(30 * 1024);
  });

  it('invalid MJML is a 400 MJML_INVALID', async () => {
    await expect(renderEmail('<mjml><mj-body><mj-nope/></mj-body></mjml>', FULL)).rejects.toMatchObject({ status: 400, code: 'MJML_INVALID' });
    await expect(renderEmail('not mjml at all', FULL)).rejects.toMatchObject({ status: 400, code: 'MJML_INVALID' });
  });
});
