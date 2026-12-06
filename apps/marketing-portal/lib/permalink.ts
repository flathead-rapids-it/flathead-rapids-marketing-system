// Safe link to the original post on Facebook or Instagram. Only https links on the platform's own host are allowed.
const HOSTS: Record<string, string[]> = {
  facebook: ['facebook.com', 'fb.com', 'fb.watch'],
  instagram: ['instagram.com'],
};

/** Returns the link when it is https, has no credentials, and its host is the platform's own host (or a subdomain). Otherwise null. */
export function safePermalink(platform: string, url: string | null | undefined): string | null {
  const hosts = HOSTS[platform];
  if (!hosts || typeof url !== 'string' || !url) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const h = u.hostname.toLowerCase();
  return hosts.some((d) => h === d || h.endsWith(`.${d}`)) ? u.toString() : null;
}
