// Who is uploading: a name plus a contact the server has verified. "Remember me" keeps it in
// localStorage; otherwise it lives in sessionStorage and goes away with the tab.

const KEY = 'frys-upload-identity-v1';

export type Identity = {
  name: string;
  kind: 'email' | 'phone';
  contact: string;
  token: string;
  expires_at: string;
};

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type Stores = { local?: Store; session?: Store };

const valid = (v: any, now: number): v is Identity =>
  v &&
  typeof v.name === 'string' && v.name.length > 0 &&
  (v.kind === 'email' || v.kind === 'phone') &&
  typeof v.contact === 'string' &&
  typeof v.token === 'string' &&
  Date.parse(v.expires_at) > now;

export function loadIdentity(stores: Stores, now = Date.now()): Identity | null {
  for (const s of [stores.local, stores.session]) {
    try {
      const raw = s?.getItem(KEY);
      if (!raw) continue;
      const v = JSON.parse(raw);
      if (valid(v, now)) return v;
      s?.removeItem(KEY); // expired or damaged
    } catch {
      /* storage blocked: treat as nothing saved */
    }
  }
  return null;
}

export function saveIdentity(stores: Stores, id: Identity, remember: boolean): void {
  clearIdentity(stores);
  try {
    (remember ? stores.local : stores.session)?.setItem(KEY, JSON.stringify(id));
  } catch {
    /* storage full or blocked: the page still works for this visit */
  }
}

export function clearIdentity(stores: Stores): void {
  for (const s of [stores.local, stores.session]) {
    try {
      s?.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }
}

/** "pat@example.com" -> "p**@example.com", "+14065550134" -> "+1•••••••0134". Shown on screen only. */
export function maskContact(kind: 'email' | 'phone', contact: string): string {
  if (kind === 'phone') return contact.length > 6 ? `${contact.slice(0, 2)}${'•'.repeat(contact.length - 6)}${contact.slice(-4)}` : contact;
  const [user, domain] = contact.split('@');
  return domain ? `${user.slice(0, 1)}${'•'.repeat(Math.max(1, user.length - 1))}@${domain}` : contact;
}
