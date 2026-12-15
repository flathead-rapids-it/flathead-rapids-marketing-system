// Owner: PR 7 (Templates). Today's values until then.
export const TEMPLATES = '/mail/templates/';
/** The message editor (a message is what the design calls a template). IDs here are message IDs. */
export const TEMPLATE_DESIGN = '/mail/messages/edit/';
/** The layout editor. IDs here are layout IDs. */
export const TEMPLATE_LAYOUT = '/mail/templates/edit/';
/** The layouts list is a view (?view=layouts) of the templates page until PR 7. */
export const TEMPLATE_LAYOUTS = '/mail/templates/';
export const layoutHref = (id: string) => `${TEMPLATE_LAYOUT}?id=${encodeURIComponent(id)}`;
export const messageHref = (id: string, layout?: string | null) => `${TEMPLATE_DESIGN}?id=${encodeURIComponent(id)}${layout ? `&layout=${encodeURIComponent(layout)}` : ''}`;
