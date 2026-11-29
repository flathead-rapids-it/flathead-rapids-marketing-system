/**
 * Runs a service's Express app on AWS Lambda behind API Gateway (HTTP API).
 *
 * - The API sends paths like /ingest/v1/uploads. The app expects /uploads,
 *   so basePath is stripped first.
 * - Secrets are not put in Lambda settings, where anyone with console access can
 *   read them. SECRET_ARNS lists them instead, as {"ENV_NAME": "<secret arn>"}.
 *   They are read once per cold start and put on process.env BEFORE the app loads,
 *   because some modules read process.env when they are first imported.
 */
import serverless from 'serverless-http';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import type { Express } from 'express';

type Handler = (event: unknown, context: unknown) => Promise<unknown>;

export interface SecretReader {
  (arn: string): Promise<string | undefined>;
}

const defaultReader: SecretReader = async (arn) => {
  const client = new SecretsManagerClient({ region: process.env.AWS_REGION });
  try {
    const out = await client.send(new GetSecretValueCommand({ SecretId: arn }));
    return out.SecretString;
  } catch (err) {
    // A secret created by Terraform but not filled in yet has no value.
    if ((err as { name?: string }).name === 'ResourceNotFoundException') return undefined;
    throw err;
  }
};

/** Reads each secret named in SECRET_ARNS into process.env. Leaves values already set alone. */
export async function loadSecrets(
  env: NodeJS.ProcessEnv = process.env,
  read: SecretReader = defaultReader
): Promise<void> {
  const raw = env.SECRET_ARNS?.trim();
  if (!raw) return;
  let map: Record<string, string>;
  try {
    map = JSON.parse(raw);
  } catch {
    throw new Error('SECRET_ARNS is not valid JSON');
  }
  await Promise.all(
    Object.entries(map).map(async ([name, arn]) => {
      if (env[name]) return;
      const value = await read(arn);
      // A secret that exists but has no value yet (e.g. a key not uploaded) stays unset.
      if (value !== undefined) env[name] = value;
    })
  );
}

/** Finds the Express app in what the loader returned (CommonJS may nest default twice). */
export function unwrapApp(loaded: unknown): Express {
  let x: any = loaded;
  for (let i = 0; i < 3 && x && typeof x === 'object' && 'default' in x; i++) x = x.default;
  if (typeof x !== 'function') throw new Error('loadApp did not return an Express app');
  return x as Express;
}

/**
 * Builds a Lambda handler. loadApp is called once, after secrets are loaded.
 * It may return the app or the app's module.
 * Example: export const handler = createApiHandler(() => import('./app.js'), '/ingest/v1');
 */
export function createApiHandler(
  loadApp: () => Promise<unknown>,
  basePath: string,
  read?: SecretReader
): Handler {
  let ready: Promise<Handler> | undefined;
  const init = async (): Promise<Handler> => {
    await loadSecrets(process.env, read);
    const app = unwrapApp(await loadApp());
    return serverless(app, { basePath }) as Handler;
  };
  return async (event, context) => {
    // A failed start is retried on the next request instead of being cached forever.
    ready ??= init().catch((err) => {
      ready = undefined;
      throw err;
    });
    return (await ready)(event, context);
  };
}
