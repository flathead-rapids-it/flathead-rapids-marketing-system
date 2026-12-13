// Email lint (design 7.1 and 7.3, plan review 2.6). Pure: no network, no database. Errors block a send, warnings do not.
// The lint reads the filled MJML (alt text, colours, button height) and the rendered HTML and text.
import { MERGE_TAGS, mergeTagsIn } from './merge.js';

export type TemplateKind = 'marketing' | 'guaranteed';
export interface Issue { code: string; message: string }
export interface ImageMeta { src: string; width?: number; height?: number; bytes?: number; format?: string }
export interface LintInput {
  kind: TemplateKind;
  subject: string;
  preheader: string;
  mjml: string;
  html: string;
  text: string;
  images?: ImageMeta[];
  /** Children's names, to catch a full name in a subject, preheader or link. */
  playerNames?: { first_name: string; last_name: string }[];
}
export interface LintResult { ok: boolean; errors: Issue[]; warnings: Issue[]; html_bytes: number }

export const LIMITS = {
  subjectWarn: 60,
  preheaderMin: 40,
  preheaderMax: 90,
  htmlErrorBytes: 90 * 1024, // Gmail clips near 102 KB. Fail early.
  imageBytes: 200 * 1024,
  gifBytes: 1024 * 1024,
  minFontPx: 14,
  minButtonPx: 44,
  minContrast: 4.5,
} as const;

export const CLUB_NAME = 'Flathead Rapids';
export const POSTAL_ADDRESS = 'PO Box 2336, Columbia Falls, MT 59912';

const attrs = (tag: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1].toLowerCase()] = m[2];
  return out;
};
const tagsOf = (src: string, name: string): Record<string, string>[] => [...src.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => attrs(m[0]));

/** The elements of the MJML body with the defaults from <mj-attributes> applied (mj-all, then the element's own default). */
function bodyElements(mjml: string, names: string[]): Record<string, string>[] {
  const at = mjml.search(/<mj-body\b/);
  const head = at < 0 ? '' : mjml.slice(0, at);
  const body = at < 0 ? mjml : mjml.slice(at);
  const all = tagsOf(head, 'mj-all')[0] ?? {};
  return [...body.matchAll(new RegExp(`<(${names.join('|')})\\b[^>]*>`, 'gi'))].map((m) => ({ ...all, ...(tagsOf(head, m[1])[0] ?? {}), ...attrs(m[0]), tag: m[1].toLowerCase() }));
}
const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

function lum(hex: string): number | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
export function contrast(a: string, b: string): number | null {
  const la = lum(a);
  const lb = lum(b);
  if (la === null || lb === null) return null;
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Readable text of the HTML: no head, no hidden preheader, no tags. */
function visibleText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/i, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<div style="display:none;[^"]*max-height:0px[^"]*">[\s\S]*?<\/div>/, '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function lintEmail(i: LintInput): LintResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const err = (code: string, message: string) => errors.push({ code, message });
  const warn = (code: string, message: string) => warnings.push({ code, message });
  const html_bytes = Buffer.byteLength(i.html, 'utf8');

  // Subject and preheader
  const subject = i.subject.trim();
  if (!subject) err('SUBJECT_MISSING', 'The subject is empty.');
  if (subject.length > LIMITS.subjectWarn) warn('SUBJECT_LONG', `The subject is ${subject.length} characters. Phones show about ${LIMITS.subjectWarn}.`);
  if (/^\s*(re|fwd?)\s*:/i.test(subject)) err('SUBJECT_FAKE_REPLY', 'The subject starts with Re: or Fwd:, which looks like a fake reply.');
  const subjectLetters = subject.replace(/[^A-Za-z]/g, '');
  if (subjectLetters.length >= 6 && subjectLetters === subjectLetters.toUpperCase()) err('SUBJECT_ALL_CAPS', 'The subject is in ALL CAPS.');
  const pre = i.preheader.trim();
  if (!pre) err('PREHEADER_MISSING', 'The preview line (preheader) is empty.');
  else if (pre.length < LIMITS.preheaderMin || pre.length > LIMITS.preheaderMax) warn('PREHEADER_LENGTH', `The preview line is ${pre.length} characters. Aim for ${LIMITS.preheaderMin} to ${LIMITS.preheaderMax}.`);

  // Plain text, size, language, dark mode, headings
  if (!i.text.trim()) err('TEXT_MISSING', 'The plain-text part is empty.');
  if (html_bytes > LIMITS.htmlErrorBytes) err('HTML_TOO_LARGE', `The HTML is ${Math.round(html_bytes / 1024)} KB. Gmail clips near 102 KB and hides what is below, so the limit is ${LIMITS.htmlErrorBytes / 1024} KB.`);
  if (!/<html[^>]*\slang="[a-z-]+"/i.test(i.html)) err('LANG_MISSING', 'The <html> tag has no lang attribute.');
  if (!/<meta[^>]*name="color-scheme"/i.test(i.html)) err('DARK_MODE_MISSING', 'The color-scheme meta tag is missing, so dark mode may invert the email badly.');
  const heads = [...i.html.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
  if (heads.filter((h) => h === 1).length !== 1) err('H1_COUNT', `The email needs exactly one main heading (h1). It has ${heads.filter((h) => h === 1).length}.`);
  for (let k = 1; k < heads.length; k++) if (heads[k] > heads[k - 1] + 1) { warn('HEADING_ORDER', 'A heading skips a level.'); break; }

  // Images
  const mjImages = bodyElements(i.mjml, ['mj-image']);
  for (const a of mjImages) {
    if (a.alt === undefined) err('IMG_ALT_MISSING', `An image (${a.src ?? 'no src'}) has no alt text.`);
    else if (a.alt.trim() === '' && !(a['css-class'] ?? '').split(/\s+/).includes('decorative')) err('IMG_ALT_MISSING', `An image (${a.src ?? 'no src'}) has empty alt text. Describe it, or mark it decorative.`);
  }
  for (const a of tagsOf(i.html, 'img')) {
    if (a.alt === undefined) err('IMG_ALT_MISSING', `An <img> (${a.src ?? 'no src'}) has no alt attribute.`);
    if (a.src && !/^https:\/\//i.test(a.src)) err('IMG_NOT_HTTPS', `Image ${a.src} is not an https link.`);
    if (/\.(webp|svg)(\?|#|$)/i.test(a.src ?? '')) err('IMG_FORMAT', `Image ${a.src} is WebP or SVG. Use JPEG or PNG: Outlook and some apps drop the others.`);
  }
  for (const m of i.images ?? []) {
    const fmt = (m.format ?? m.src.split('?')[0].split('.').pop() ?? '').toLowerCase().replace('jpg', 'jpeg');
    if (fmt === 'webp' || fmt === 'svg' || fmt === 'svg+xml') err('IMG_FORMAT', `Image ${m.src} is ${fmt}. Use JPEG or PNG.`);
    const cap = fmt === 'gif' ? LIMITS.gifBytes : LIMITS.imageBytes;
    if (m.bytes !== undefined && m.bytes > cap) err('IMG_TOO_HEAVY', `Image ${m.src} is ${Math.round(m.bytes / 1024)} KB. The limit is ${cap / 1024} KB.`);
  }
  const words = visibleText(i.html).split(' ').filter(Boolean).length;
  if (mjImages.length > 0 && words < 15) err('IMAGE_ONLY', 'The email is mostly an image. Add real text: many apps block images, and screen readers cannot read a picture.');

  // Links
  const links = [...i.html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)].map((m) => ({ a: attrs(m[0]), label: m[0].replace(/<[^>]+>/g, '').trim() }));
  for (const { a, label } of links) {
    const href = (a.href ?? '').trim();
    if (!href || href === '#') err('LINK_EMPTY', `A link ("${label}") has no address.`);
    else if (!/^(https:\/\/|mailto:|tel:)/i.test(href) && href !== '{{unsubscribe_url}}') err('LINK_NOT_HTTPS', `A link (${href.slice(0, 60)}) does not start with https://.`);
    if (/^https:\/\/(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd)\//i.test(href)) err('LINK_SHORTENER', `${href} is a link shortener.`);
    if (/^(click here|here|read more|link|this link)$/i.test(label)) warn('LINK_TEXT_VAGUE', `The link text "${label}" says nothing. Use real words, like "See the schedule".`);
    if (mergeTagsIn(href).some((t) => t.name !== 'unsubscribe_url')) err('URL_HAS_PERSONAL_TAG', 'A link address holds a name tag. Names never go into a URL.');
  }

  // Merge tags and left-over markers
  const used = [...mergeTagsIn(i.subject), ...mergeTagsIn(i.preheader), ...mergeTagsIn(i.html), ...mergeTagsIn(i.text)];
  for (const n of new Set(used.map((t) => t.name))) if (!(MERGE_TAGS as readonly string[]).includes(n)) err('UNKNOWN_MERGE_TAG', `Unknown merge tag {{${n}}}. Allowed: ${MERGE_TAGS.join(', ')}.`);
  if (/\{\{\s*slot|\[\[\/?if:/.test(i.html + i.mjml)) err('UNFILLED_SLOT', 'The layout has a slot or condition marker that was not filled.');
  if (/\{\{\s*player_first_names/.test(`${i.subject} ${i.preheader}`)) err('CHILD_NAME_IN_SUBJECT', "A player's name is in the subject or preview line. Names go in the body only.");

  // Child's full name: subject, preheader, links. In the body it is a warning.
  for (const p of i.playerNames ?? []) {
    const full = [letters(p.first_name) + letters(p.last_name), letters(p.last_name) + letters(p.first_name)];
    if (!letters(p.first_name) || !letters(p.last_name)) continue;
    const hit = (s: string) => full.some((f) => letters(s).includes(f));
    if (hit(i.subject) || hit(i.preheader)) err('CHILD_FULL_NAME', "A player's full name is in the subject or preview line. Use the first name in the body only.");
    if (links.some((l) => hit(decodeURIComponent((l.a.href ?? '').replace(/%(?![0-9a-f]{2})/gi, '%25'))))) err('CHILD_FULL_NAME', "A player's full name is in a link address.");
    if (hit(visibleText(i.html))) warn('CHILD_FULL_NAME_BODY', "A player's full name is in the body. Use first names only.");
  }

  // Look: colours, size, buttons, Outlook-unsafe CSS
  for (const el of bodyElements(i.mjml, ['mj-text', 'mj-button', 'mj-section', 'mj-column', 'mj-wrapper'])) {
    const fg = el.color;
    const bg = el['background-color'] ?? el['container-background-color'] ?? '#ffffff';
    const ratio = fg ? contrast(fg, bg) : null;
    if (ratio !== null && ratio < LIMITS.minContrast) err('LOW_CONTRAST', `Text ${fg} on ${bg} has contrast ${ratio.toFixed(1)}:1. It needs ${LIMITS.minContrast}:1.`);
  }
  for (const el of bodyElements(i.mjml, ['mj-text', 'mj-button'])) {
    const px = parseInt(el['font-size'] ?? '', 10);
    if (px && px < LIMITS.minFontPx) { warn('FONT_SMALL', `Text is ${px}px. Keep it at ${LIMITS.minFontPx}px or more.`); break; }
  }
  for (const b of bodyElements(i.mjml, ['mj-button'])) {
    const h = parseInt(b.height ?? '', 10);
    if (!h) warn('BUTTON_HEIGHT_UNSET', 'A button has no height. Buttons need 44 px for thumbs.');
    else if (h < LIMITS.minButtonPx) err('BUTTON_SMALL', `A button is ${h}px high. It needs ${LIMITS.minButtonPx}px.`);
  }
  const customCss = [...i.mjml.matchAll(/<mj-(?:style|raw)\b[^>]*>([\s\S]*?)<\/mj-(?:style|raw)>/g)].map((m) => m[1]).join('\n');
  if (/\bposition\s*:|display\s*:\s*(flex|grid)/i.test(customCss)) err('CSS_NOT_OUTLOOK_SAFE', 'The style uses position, flex or grid. Outlook ignores them. Use MJML sections and columns.');

  // Words that must not appear
  const readable = `${i.subject} ${i.preheader} ${visibleText(i.html)} ${i.text}`;
  if (/reply to this e-?mail/i.test(readable)) err('FORBIDDEN_PHRASE', 'The text says "reply to this email". The club does not use that wording.');
  if (/consent (is|has) not (been )?checked|a person must check every photo/i.test(readable)) err('FORBIDDEN_PHRASE', 'The text has a consent disclaimer. None may appear.');
  if (/\bcontact us\b/i.test(readable)) warn('CONTACT_US', 'The text says "contact us". Name a person or a page instead.');

  // Footer by type
  const hasUnsub = /\{\{\s*unsubscribe_url/.test(i.html);
  if (i.kind === 'marketing') {
    if (!i.html.includes(CLUB_NAME)) err('FOOTER_CLUB_NAME', 'The footer has no club name.');
    if (!i.html.includes(POSTAL_ADDRESS)) err('FOOTER_ADDRESS', `The footer has no postal address (${POSTAL_ADDRESS}).`);
    if (!hasUnsub) err('FOOTER_OPT_OUT', 'The footer has no opt-out link ({{unsubscribe_url}}).');
  } else if (hasUnsub || /unsubscribe/i.test(visibleText(i.html))) {
    err('GUARANTEED_HAS_OPT_OUT', 'A service message has no opt-out link.');
  }

  return { ok: errors.length === 0, errors, warnings, html_bytes };
}
