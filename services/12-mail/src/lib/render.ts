// MJML to email HTML (design 7.1). Runs in the service only (never in the browser bundle), so the preview and the
// sent mail are the same bytes.
import mjml2html from 'mjml';
import { badRequest } from './errors.js';
import { fillSlots, slotNamesIn, type MergeValues, fillMerge } from './merge.js';
import { htmlToPlainText } from './plaintext.js';

export interface Content {
  subject: string;
  preheader: string;
  slots: Record<string, string>;
}

export interface Rendered {
  /** HTML with merge tags still in it ({{first_name|there}}, {{unsubscribe_url}}). Fill them per recipient. */
  html: string;
  text: string;
  /** The MJML after slots were filled (what the lint reads for alt text and colours). */
  mjml: string;
  bytes: number;
}

/** Compile MJML in strict mode. A broken template is a 400 with the MJML messages, never a half-made email. */
export async function compile(mjml: string): Promise<string> {
  try {
    const out = await mjml2html(mjml, { validationLevel: 'strict', minify: false, keepComments: false });
    return out.html;
  } catch (e: any) {
    const list: string[] = (e?.errors ?? []).map((x: any) => `line ${x.line}: ${x.message}`);
    throw badRequest(`The MJML is not valid. ${list.slice(0, 5).join(' | ') || String(e?.message ?? e).slice(0, 300)}`, 'MJML_INVALID');
  }
}

/** Layout plus content to HTML and plain text. Merge tags stay in; see fillMerge. */
export async function renderEmail(mjml: string, content: Content, textOverride?: string | null): Promise<Rendered> {
  const filled = fillSlots(mjml, { ...content.slots, subject: content.subject, preheader: content.preheader });
  const html = await compile(filled);
  const text = textOverride?.trim() ? textOverride : htmlToPlainText(html);
  return { html, text, mjml: filled, bytes: Buffer.byteLength(html, 'utf8') };
}

/** One recipient's copy: merge tags filled, HTML escaped. The text part and subject are filled raw. */
export function forRecipient(r: Rendered, subject: string, values: MergeValues): { html: string; text: string; subject: string } {
  return { html: fillMerge(r.html, values, true), text: fillMerge(r.text, values, false).replace(/\n{3,}/g, '\n\n'), subject: fillMerge(subject, values, false) };
}

/** Example words for every slot a layout names, so a layout can be linted and previewed before any content exists. */
export function sampleContent(mjml: string): Content {
  const slots: Record<string, string> = {};
  for (const n of slotNamesIn(mjml)) {
    if (n === 'subject' || n === 'preheader') continue;
    if (n.endsWith('_url')) slots[n] = `https://example.org/${n}`;
    else if (n === 'image_alt') slots[n] = 'Players warming up on the field';
    else if (n === 'who_to_ask') slots[n] = 'Questions about this? Ask {{coach_name}}.';
    else if (n.endsWith('_text')) slots[n] = 'See the details';
    else slots[n] = `Sample words for the ${n.replace(/_/g, ' ')} part of the email. They only show how the layout looks.`;
  }
  return { subject: 'A sample subject for this layout', preheader: 'A sample preview line that is long enough to pass the length check.', slots };
}

