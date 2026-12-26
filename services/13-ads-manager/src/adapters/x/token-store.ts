/**
 * The X token set in Secrets Manager: read the lane's credential secret, write back the three token keys and keep every other key.
 * The secret name comes only from ADS_SECRET_NAMES (set by Terraform): `x` for production, `x-sandbox` for the sandbox lane.
 * The AWS SDK is the Lambda runtime's and is loaded at first use, like executor.ts does.
 * shortcut: a write reads the secret just before it puts it back, so an owner edit of another field in the same second could be
 * lost. Secrets Manager has no compare-and-set; the window is milliseconds and the owner edits by hand rarely.
 */
import type { Lane, XTokens, XTokenStore } from './oauth2.js';

const runtimeImport = (name: string): Promise<any> => import(name);

export function secretsTokenStore(names: Record<string, string>): XTokenStore | undefined {
  const idOf = (lane: Lane): string | undefined => (lane === 'production' ? names.x : names['x-sandbox']);
  if (!names.x && !names['x-sandbox']) return undefined;
  let sm: any;
  let mod: any;
  const client = async () => { mod ??= await runtimeImport('@aws-sdk/client-secrets-manager'); sm ??= new mod.SecretsManagerClient({}); return sm; };
  const readAll = async (lane: Lane): Promise<Record<string, string> | undefined> => {
    const id = idOf(lane);
    if (!id) return undefined;
    const out = await (await client()).send(new mod.GetSecretValueCommand({ SecretId: id }));
    return out.SecretString ? (JSON.parse(out.SecretString) as Record<string, string>) : undefined;
  };
  return {
    read: readAll,
    async write(lane: Lane, tokens: XTokens) {
      const id = idOf(lane);
      if (!id) throw new Error('no secret for this lane');
      const cur = (await readAll(lane)) ?? {};
      await (await client()).send(new mod.PutSecretValueCommand({ SecretId: id, SecretString: JSON.stringify({ ...cur, ...tokens }) }));
    },
  };
}
