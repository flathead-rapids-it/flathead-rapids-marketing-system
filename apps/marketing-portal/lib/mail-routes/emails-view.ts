// Owner: PR 5 (Email detail and the one send gate). Today's values until then.
export const EMAIL_VIEW = '/mail/sends/view/';
export const sendHref = (id: string) => `${EMAIL_VIEW}?id=${encodeURIComponent(id)}`;
