// The plain-text part of an email, made from the HTML (design 7.1). Always sent with the HTML (multipart/alternative).
import { convert } from 'html-to-text';

/** The hidden preheader block MJML writes. It is not part of the readable text. */
const PREVIEW_DIV = /<div style="display:none;[^"]*max-height:0px[^"]*">[\s\S]*?<\/div>/;

export function htmlToPlainText(html: string): string {
  const body = html.replace(PREVIEW_DIV, '');
  return convert(body, {
    wordwrap: 78,
    selectors: [
      { selector: 'a', options: { linkBrackets: ['(', ')'], hideLinkHrefIfSameAsText: true } },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'img', format: 'skip' },
      { selector: 'title', format: 'skip' },
    ],
  }).replace(/\n{3,}/g, '\n\n').trim();
}
