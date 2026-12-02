// Keeps the Meta tokens out of logs, stored errors and responses.
const known = new Set<string>();

/** Remember a secret value (for example the Page token) so scrub() can remove it. */
export function addSecret(value: string | undefined): void {
  if (value && value.length >= 8) known.add(value);
}

/** Removes every known secret, `access_token=...` pairs and Bearer values from text. */
export function scrub(text: string): string {
  let out = text;
  for (const s of [...known, process.env.META_SYSTEM_USER_TOKEN ?? '']) {
    if (s.length >= 8) out = out.split(s).join('[redacted]');
  }
  return out
    .replace(/access_token=[^&\s"'\\]+/gi, 'access_token=[redacted]')
    // Meta's temporary preview link is signed: keep it out of logs and stored errors too.
    .replace(/("?download_url"?\s*[:=]\s*"?)https?:[^"\s,}]+/gi, '$1[redacted]')
    // Signed links (the Reel file, Meta's preview file): the signature is a credential.
    .replace(/([?&](?:sig|signature|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=)[^&\s"'\\]+/gi, '$1[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [redacted]');
}

/** The only logger the service uses. */
export function log(message: string, fields: Record<string, unknown> = {}): void {
  console.log(scrub(JSON.stringify({ message, ...fields })));
}
