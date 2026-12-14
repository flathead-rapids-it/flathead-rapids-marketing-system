// M6 lint cases. Each case starts from a clean marketing email and breaks one thing.
import { contrast, lintEmail, type LintInput } from '../../src/lib/lint';
import { renderEmail } from '../../src/lib/render';
import { STARTERS } from '../../src/templates/starters';

const BASE = {
  subject: 'Fall registration is open',
  preheader: 'Sign up before the first of September and pick your practice night.',
  slots: {
    headline: 'Fall registration', intro: 'Sign-ups close soon, so please do not wait until the last week of August.', body: 'Pick a night that suits your family.\n\nWe have room on every team.',
    image_url: 'https://example.org/team.jpg', image_alt: 'The U10 team after a game', button_text: 'Register now', button_url: 'https://example.org/register',
  },
};
const newsletter = STARTERS.find((s) => s.key === 'newsletter')!;
const letter = STARTERS.find((s) => s.key === 'plain-letter')!;
const schedule = STARTERS.find((s) => s.key === 'schedule-change')!;

/** Render a starter with edits, then lint. `patch` edits the html or mjml to model a hand-written layout. */
async function lint(opts: { starter?: typeof newsletter; slots?: Record<string, string>; subject?: string; preheader?: string; patch?: (i: LintInput) => LintInput; images?: LintInput['images']; playerNames?: LintInput['playerNames'] } = {}) {
  const s = opts.starter ?? newsletter;
  const c = { subject: opts.subject ?? BASE.subject, preheader: opts.preheader ?? BASE.preheader, slots: { ...BASE.slots, ...opts.slots } };
  const r = await renderEmail(s.mjml, c);
  const input: LintInput = { kind: s.kind, ...c, mjml: r.mjml, html: r.html, text: r.text, images: opts.images, playerNames: opts.playerNames };
  const out = lintEmail(opts.patch ? opts.patch(input) : input);
  return { codes: out.errors.map((e) => e.code), warns: out.warnings.map((e) => e.code), out };
}

it('a clean email has no errors and no warnings', async () => {
  const { out } = await lint();
  expect(out).toMatchObject({ ok: true, errors: [], warnings: [] });
});

describe('subject and preheader', () => {
  it('flags an empty subject, a missing preheader, a fake Re:, ALL CAPS', async () => {
    expect((await lint({ subject: '' })).codes).toContain('SUBJECT_MISSING');
    expect((await lint({ preheader: '' })).codes).toContain('PREHEADER_MISSING');
    expect((await lint({ subject: 'Re: your registration' })).codes).toContain('SUBJECT_FAKE_REPLY');
    expect((await lint({ subject: 'Fwd: schedule' })).codes).toContain('SUBJECT_FAKE_REPLY');
    expect((await lint({ subject: 'LAST CHANCE TO REGISTER' })).codes).toContain('SUBJECT_ALL_CAPS');
  });
  it('warns on a long subject and on a short or long preheader, without blocking', async () => {
    const a = await lint({ subject: 'x'.repeat(61), preheader: 'Too short' });
    expect(a.codes).toEqual([]);
    expect(a.warns).toEqual(expect.arrayContaining(['SUBJECT_LONG', 'PREHEADER_LENGTH']));
    expect((await lint({ preheader: 'y'.repeat(91) })).warns).toContain('PREHEADER_LENGTH');
  });
});

describe('images', () => {
  it('blocks an image with no alt text, or an empty one that is not marked decorative', async () => {
    expect((await lint({ slots: { image_alt: '' } })).codes).toContain('IMG_ALT_MISSING');
    const noAlt = await lint({ patch: (i) => ({ ...i, mjml: i.mjml.replace(/ alt="[^"]*"/, ''), html: i.html.replace(/ alt="[^"]*"/, '') }) });
    expect(noAlt.codes).toContain('IMG_ALT_MISSING');
  });
  it('allows empty alt on a decorative image', async () => {
    const r = await lint({ slots: { image_alt: '' }, patch: (i) => ({ ...i, mjml: i.mjml.replace('<mj-image src', '<mj-image css-class="decorative" src') }) });
    expect(r.codes).not.toContain('IMG_ALT_MISSING');
  });
  it('blocks WebP and SVG by file name and by declared format, and heavy files', async () => {
    expect((await lint({ slots: { image_url: 'https://example.org/a.webp' } })).codes).toContain('IMG_FORMAT');
    expect((await lint({ images: [{ src: 'https://example.org/a', format: 'svg' }] })).codes).toContain('IMG_FORMAT');
    expect((await lint({ images: [{ src: 'https://example.org/team.jpg', bytes: 201 * 1024 }] })).codes).toContain('IMG_TOO_HEAVY');
    expect((await lint({ images: [{ src: 'https://example.org/team.jpg', bytes: 199 * 1024 }] })).codes).not.toContain('IMG_TOO_HEAVY');
    expect((await lint({ images: [{ src: 'https://example.org/a.gif', bytes: 900 * 1024 }] })).codes).not.toContain('IMG_TOO_HEAVY');
    expect((await lint({ images: [{ src: 'https://example.org/a.gif', bytes: 1100 * 1024 }] })).codes).toContain('IMG_TOO_HEAVY');
  });
  it('blocks an image that is not https', async () => {
    expect((await lint({ slots: { image_url: 'http://example.org/team.jpg' } })).codes).toContain('IMG_NOT_HTTPS');
  });
  it('blocks an email that is only an image', async () => {
    const r = await lint({ patch: (i) => ({ ...i, html: i.html.replace(/<h1[\s\S]*<\/h1>/, '').replace(/<p [^>]*>[\s\S]*?<\/p>/g, '') }) });
    expect(r.codes).toContain('IMAGE_ONLY');
  });
});

describe('links', () => {
  it('blocks links that are not https, empty, or shortened', async () => {
    expect((await lint({ slots: { button_url: 'http://example.org/register' } })).codes).toContain('LINK_NOT_HTTPS');
    expect((await lint({ slots: { button_url: 'javascript:alert(1)' } })).codes).toContain('LINK_NOT_HTTPS');
    expect((await lint({ slots: { button_url: 'https://bit.ly/abc' } })).codes).toContain('LINK_SHORTENER');
    expect((await lint({ patch: (i) => ({ ...i, html: i.html.replace('https://example.org/register', '#') }) })).codes).toContain('LINK_EMPTY');
  });
  it('accepts https and mailto', async () => {
    expect((await lint({ slots: { button_url: 'mailto:office@example.org' } })).codes).toEqual([]);
  });
  it('warns on vague link text', async () => {
    expect((await lint({ slots: { button_text: 'Click here' } })).warns).toContain('LINK_TEXT_VAGUE');
  });
  it('blocks a name tag inside a link address', async () => {
    expect((await lint({ slots: { button_url: 'https://example.org/r?n={{player_first_names}}' } })).codes).toContain('URL_HAS_PERSONAL_TAG');
  });
});

describe("a child's name", () => {
  const joey = [{ first_name: 'Joey', last_name: 'Doe' }];
  it('blocks the full name in the subject, the preheader and a link', async () => {
    expect((await lint({ playerNames: joey, subject: 'Joey Doe is on the roster' })).codes).toContain('CHILD_FULL_NAME');
    expect((await lint({ playerNames: joey, preheader: 'Roster news for Doe, Joey and the whole team this fall.' })).codes).toContain('CHILD_FULL_NAME');
    expect((await lint({ playerNames: joey, slots: { button_url: 'https://example.org/p/joey-doe' } })).codes).toContain('CHILD_FULL_NAME');
    expect((await lint({ playerNames: joey, slots: { button_url: 'https://example.org/p?name=Joey%20Doe' } })).codes).toContain('CHILD_FULL_NAME');
  });
  it('only warns for the full name in the body, and accepts first names', async () => {
    const body = await lint({ playerNames: joey, slots: { body: 'Joey Doe scored twice.' } });
    expect(body.codes).toEqual([]);
    expect(body.warns).toContain('CHILD_FULL_NAME_BODY');
    const fine = await lint({ playerNames: joey, slots: { body: 'Joey scored twice.' } });
    expect(fine.out.warnings).toEqual([]);
  });
  it('blocks {{player_first_names}} in the subject or preheader', async () => {
    expect((await lint({ subject: 'News for {{player_first_names}}' })).codes).toContain('CHILD_NAME_IN_SUBJECT');
  });
});

describe('merge tags and markers', () => {
  it('blocks an unknown merge tag and a slot that was not filled', async () => {
    expect((await lint({ slots: { body: 'Hello {{player_full_name}}' } })).codes).toContain('UNKNOWN_MERGE_TAG');
    expect((await lint({ slots: { body: 'See {{slot:other}}' } })).codes).toContain('UNFILLED_SLOT');
  });
  it('accepts the known tags, with a fallback', async () => {
    expect((await lint({ slots: { body: 'Hi {{first_name|there}}, {{player_first_names|your player}}' } })).codes).toEqual([]);
    expect((await lint({ slots: { body: 'Ask {{coach_name}}' } })).codes).toContain('UNKNOWN_MERGE_TAG');
  });
});

describe('size, plain text, language, dark mode, headings', () => {
  it('blocks a missing plain-text part', async () => {
    expect((await lint({ patch: (i) => ({ ...i, text: ' ' }) })).codes).toContain('TEXT_MISSING');
  });
  it('blocks HTML over 90 KB', async () => {
    expect((await lint({ patch: (i) => ({ ...i, html: i.html + '<!-- ' + 'x'.repeat(91 * 1024) + ' -->' }) })).codes).toContain('HTML_TOO_LARGE');
    expect((await lint({ patch: (i) => ({ ...i, html: i.html + '<!-- ' + 'x'.repeat(10 * 1024) + ' -->' }) })).codes).not.toContain('HTML_TOO_LARGE');
  });
  it('blocks a missing lang, missing color-scheme, and a wrong number of h1', async () => {
    expect((await lint({ patch: (i) => ({ ...i, html: i.html.replace(/ lang="en"/, '') }) })).codes).toContain('LANG_MISSING');
    expect((await lint({ patch: (i) => ({ ...i, html: i.html.replace(/<meta name="color-scheme"[^>]*>/, '') }) })).codes).toContain('DARK_MODE_MISSING');
    expect((await lint({ patch: (i) => ({ ...i, html: i.html.replace('<h1', '<h2').replace('</h1>', '</h2>') }) })).codes).toContain('H1_COUNT');
    expect((await lint({ patch: (i) => ({ ...i, html: i.html.replace('<h1', '<h1>a</h1><h1') }) })).codes).toContain('H1_COUNT');
  });
});

describe('look', () => {
  it('computes WCAG contrast', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#0b5cad', '#ffffff')!).toBeGreaterThan(4.5);
  });
  it('blocks low contrast, small buttons, and CSS Outlook ignores; warns on small type', async () => {
    expect((await lint({ patch: (i) => ({ ...i, mjml: i.mjml.replace('color="#ffffff" container-background-color', 'color="#2a4570" container-background-color') }) })).codes).toContain('LOW_CONTRAST');
    expect((await lint({ patch: (i) => ({ ...i, mjml: i.mjml.replace('<mj-button href', '<mj-button height="30px" href') }) })).codes).toContain('BUTTON_SMALL');
    expect((await lint({ patch: (i) => ({ ...i, mjml: i.mjml.replace('</mj-style>', '.a{display:flex;position:absolute}</mj-style>') }) })).codes).toContain('CSS_NOT_OUTLOOK_SAFE');
    expect((await lint({ patch: (i) => ({ ...i, mjml: i.mjml.replace('font-size="14px"', 'font-size="12px"') }) })).warns).toContain('FONT_SMALL');
  });
});

describe('words that must not appear', () => {
  it('blocks "reply to this email" and a consent disclaimer; warns on "contact us"', async () => {
    expect((await lint({ slots: { body: 'Just reply to this email to sign up.' } })).codes).toContain('FORBIDDEN_PHRASE');
    expect((await lint({ slots: { body: 'Consent is not checked. A person must check every photo.' } })).codes).toContain('FORBIDDEN_PHRASE');
    const c = await lint({ slots: { body: 'To ask anything, contact us at the field.' } });
    expect(c.codes).toEqual([]);
    expect(c.warns).toContain('CONTACT_US');
  });
});

describe('footer by type', () => {
  it('a marketing email needs the club name, the postal address and the opt-out link', async () => {
    expect((await lint({ starter: letter, patch: (i) => ({ ...i, html: i.html.replace(/PO Box 2336, Columbia Falls, MT 59912/g, '') }) })).codes).toContain('FOOTER_ADDRESS');
    expect((await lint({ starter: letter, patch: (i) => ({ ...i, html: i.html.replace(/\{\{unsubscribe_url\}\}/g, 'https://example.org/') }) })).codes).toContain('FOOTER_OPT_OUT');
    expect((await lint({ starter: letter, patch: (i) => ({ ...i, html: i.html.replace(/Flathead Rapids/g, 'The Club') }) })).codes).toContain('FOOTER_CLUB_NAME');
  });
  it('a guaranteed email must not have an opt-out link or word', async () => {
    expect((await lint({ starter: schedule, slots: { change_summary: 'Moved.', new_time: 'Tue 6 PM' } })).codes).toEqual([]);
    expect((await lint({ starter: schedule, patch: (i) => ({ ...i, html: i.html + '<a href="{{unsubscribe_url}}">x</a>' }) })).codes).toContain('GUARANTEED_HAS_OPT_OUT');
    expect((await lint({ starter: schedule, slots: { body: 'You can unsubscribe any time.' } })).codes).toContain('GUARANTEED_HAS_OPT_OUT');
  });
});
