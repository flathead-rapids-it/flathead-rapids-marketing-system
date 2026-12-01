// Run a portal's dev server on this machine against the LIVE staging APIs.
// Usage: node scripts/preview.mjs <marketing|upload>   (stop with Ctrl+C)
// Reads the staging values from GitHub (`gh variable list --env staging`),
// writes them to the app's git-ignored .env.local, then starts `next dev`.
// No secrets are involved. It touches live data and the real Facebook Page.
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const apps = {
  marketing: { dir: 'apps/marketing-portal', port: 3010 },
  upload: { dir: 'apps/upload-portal', port: 3000 },
};
const app = apps[process.argv[2]];
if (!app) {
  console.error('Usage: node scripts/preview.mjs <marketing|upload>');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = execFileSync('gh', ['variable', 'list', '--env', 'staging', '--json', 'name,value'], {
  cwd: root,
  encoding: 'utf8',
});
const vars = Object.fromEntries(JSON.parse(raw).map((v) => [v.name, v.value]));
for (const k of ['ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID', 'INGEST_URL', 'API_URL']) {
  if (!vars[k]) {
    console.error(`Missing staging variable ${k}. Run: gh auth status`);
    process.exit(1);
  }
}

const lines = [
  '# Written by scripts/preview.mjs. Ignored by git.',
  `NEXT_PUBLIC_ENTRA_TENANT_ID=${vars.ENTRA_TENANT_ID}`,
  `NEXT_PUBLIC_ENTRA_CLIENT_ID=${vars.ENTRA_CLIENT_ID}`,
  `NEXT_PUBLIC_INGEST_URL=${vars.INGEST_URL}`,
  `NEXT_PUBLIC_API_URL=${vars.API_URL}`,
];
// The API scope falls back to api://<client id>/access_as_user when unset.
if (vars.ENTRA_API_SCOPE) lines.push(`NEXT_PUBLIC_ENTRA_API_SCOPE=${vars.ENTRA_API_SCOPE}`);
writeFileSync(join(root, app.dir, '.env.local'), lines.join('\n') + '\n');

// Run next with the same Node as this script (no PATH lookup).
const nextBin = createRequire(join(root, app.dir, 'package.json')).resolve('next/dist/bin/next');
console.log(`Preview: http://localhost:${app.port}  (live staging data; Ctrl+C to stop)`);
const child = spawn(process.execPath, [nextBin, 'dev', '-p', String(app.port)], {
  cwd: join(root, app.dir),
  stdio: 'inherit',
  // Next spawns `node` from PATH for CSS; make it this same Node.
  env: { ...process.env, PATH: dirname(process.execPath) + delimiter + process.env.PATH },
});
child.on('exit', (code) => process.exit(code ?? 0));
