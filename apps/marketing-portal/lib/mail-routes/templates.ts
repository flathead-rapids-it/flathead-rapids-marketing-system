// Owner: PR 7 (Templates). The library, the message editor and the layout editor now live under /mail/templates/.
// Old addresses (/mail/messages/edit/, /mail/templates/edit/, /mail/templates/?view=layouts) are thin stub pages that point here.
export const TEMPLATES = '/mail/templates/';
/** The message editor (a message is what the design calls a template). IDs here are message IDs. */
export const TEMPLATE_DESIGN = '/mail/templates/design/';
/** The layout editor. IDs here are layout IDs. */
export const TEMPLATE_LAYOUT = '/mail/templates/layout/';
/** The layouts list (admin, advanced). */
export const TEMPLATE_LAYOUTS = '/mail/templates/layouts/';
export const layoutHref = (id: string) => `${TEMPLATE_LAYOUT}?id=${encodeURIComponent(id)}`;
export const messageHref = (id: string, layout?: string | null) => `${TEMPLATE_DESIGN}?id=${encodeURIComponent(id)}${layout ? `&layout=${encodeURIComponent(layout)}` : ''}`;
