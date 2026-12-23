// Is this person id a real, usable person in People? Studio never reads the people table: it asks Mail's narrow lookup
// (id, name, status only) with the caller's own sign-in. Off (no check) until MAIL_API_URL is set by Terraform (service_config.tf).
export type PersonCheck = 'ok' | 'missing' | 'unusable' | 'unchecked';

type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

/**
 * 'unchecked' = no Mail address configured (the check is not enforced). Throws when Mail cannot be asked, so a person is never
 * attached on a guess. A merged-away or deceased person is 'unusable': attach to the record they became.
 */
export async function checkPerson(personId: string, authorization: string | undefined, env: Record<string, string | undefined> = process.env, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<PersonCheck> {
  const base = env.MAIL_API_URL?.replace(/\/$/, '');
  if (!base) return 'unchecked';
  const res = await fetchImpl(`${base}/people/lookup?ids=${encodeURIComponent(personId)}`, { headers: authorization ? { Authorization: authorization } : {} });
  if (!res.ok) throw Object.assign(new Error('People lookup failed'), { name: 'PeopleLookupFailed', code: String(res.status) });
  const row = ((await res.json())?.data ?? []).find((p: { id?: string }) => p.id === personId);
  if (!row) return 'missing';
  return row.status === 'merged' || row.status === 'deceased' ? 'unusable' : 'ok';
}
