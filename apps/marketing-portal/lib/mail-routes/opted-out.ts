// Owner: PR 2 (Opted out moves to People). The list and the detail page live under /people/. The old /mail/suppressions/ pages are stubs.
export const OPTED_OUT = '/people/opted-out/';
export const OPTED_OUT_VIEW = '/people/opted-out/view/';
export const suppressionHref = (id: string) => `${OPTED_OUT_VIEW}?id=${encodeURIComponent(id)}`;
