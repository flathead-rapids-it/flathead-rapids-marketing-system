// Every id a person was known by in People, found by the SERVER (review M-C). "Delete this person's face data" must not trust the
// browser's list: a caller that sends no `also` would erase only the groups behind one id and report success.
// Asks Mail's narrow lookup (?merged_into=, a page of 200 at a time) with the caller's own sign-in, and follows the chain to its end
// (A into B into C). A page that comes back full is never taken for the whole list: it asks for the next one.
// Off (null) until MAIL_API_URL is set (service_config.tf); then the client's list is all there is.
export const PAGE = 200;
/** The most ids one erase handles. More than this is refused, never cut. */
export const MAX_MERGED_IDS = 500;

type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;

export class TooManyMerged extends Error {}

/** All ids merged into `personId`, directly or through a chain, not including `personId`. null when the check is not configured. */
export async function mergedIdsOf(personId: string, authorization: string | undefined, env: Record<string, string | undefined> = process.env, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<string[] | null> {
  const base = env.MAIL_API_URL?.replace(/\/$/, '');
  if (!base) return null;
  const seen = new Set<string>([personId]);
  const found: string[] = [];
  let frontier = [personId];
  while (frontier.length) {
    const next: string[] = [];
    for (const id of frontier) {
      for (let offset = 0; ; offset += PAGE) {
        const res = await fetchImpl(`${base}/people/lookup?merged_into=${encodeURIComponent(id)}&limit=${PAGE}&offset=${offset}`, { headers: authorization ? { Authorization: authorization } : {} });
        if (!res.ok) throw Object.assign(new Error('People lookup failed'), { name: 'PeopleLookupFailed', code: String(res.status) });
        const page: { id: string }[] = (await res.json())?.data ?? [];
        for (const p of page) {
          if (seen.has(p.id)) continue;
          seen.add(p.id);
          found.push(p.id);
          next.push(p.id);
          if (found.length > MAX_MERGED_IDS) throw new TooManyMerged(`This person was merged from more than ${MAX_MERGED_IDS} records.`);
        }
        if (page.length < PAGE) break; // a short page is the last one
      }
    }
    frontier = next;
  }
  return found;
}
