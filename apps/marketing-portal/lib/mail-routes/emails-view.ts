// Owner: PR 5 (Email detail and the one send gate).
export const EMAIL_VIEW = '/mail/emails/view/';
export const sendHref = (id: string) => `${EMAIL_VIEW}?id=${encodeURIComponent(id)}`;
