// Owner: PR 2 (Opted out moves to People). Today's values until then.
export const OPTED_OUT = '/mail/suppressions/';
export const OPTED_OUT_VIEW = '/mail/suppressions/view/';
export const suppressionHref = (id: string) => `${OPTED_OUT_VIEW}?id=${encodeURIComponent(id)}`;
