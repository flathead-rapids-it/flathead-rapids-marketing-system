// The four starter layouts. The MJML is in the .mjml files next to this one (copied into starters.generated.ts by
// `npm run gen:starters`, because the Lambda bundle cannot read a folder).
import type { TemplateKind } from '../lib/lint.js';
import { STARTER_MJML } from './starters.generated.js';

export interface Starter { key: string; name: string; kind: TemplateKind; description: string; mjml: string }

const META: Omit<Starter, 'mjml'>[] = [
  { key: 'newsletter', name: 'Newsletter', kind: 'marketing', description: 'Headline, intro, optional picture, body, optional button.' },
  { key: 'event', name: 'Event announcement', kind: 'marketing', description: 'Headline, when and where, intro, optional picture, body, optional button.' },
  { key: 'plain-letter', name: 'Plain letter', kind: 'marketing', description: 'A letter: headline, body, sign-off. No picture, no button.' },
  { key: 'schedule-change', name: 'Schedule change', kind: 'guaranteed', description: 'A service message about a changed time or place. No opt-out link. An admin approves each version before use.' },
];

export const STARTERS: Starter[] = META.map((m) => ({ ...m, mjml: STARTER_MJML[m.key] }));
export const starterByKey = (key: string): Starter | undefined => STARTERS.find((s) => s.key === key);
