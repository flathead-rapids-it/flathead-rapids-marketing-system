// Bundles one service's Lambda handler into a zip that AWS Lambda can run.
// Usage: node scripts/package-lambda.mjs <service-dir> <out.zip>
//   e.g. node scripts/package-lambda.mjs 03-media-guard build/guard.zip
// The zip holds one file, dist/lambda.js (the handler Terraform points at).
// The AWS SDK v3 ships inside the nodejs22 Lambda runtime, so it is left out.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [service, out] = process.argv.slice(2);
if (!service || !out) {
  console.error('Usage: node scripts/package-lambda.mjs <service-dir> <out.zip>');
  process.exit(1);
}

const entry = join(root, 'services', service, 'src', 'lambda.ts');
if (!existsSync(entry)) {
  console.error(`No Lambda handler at ${entry}`);
  process.exit(1);
}

const stage = join(root, 'build', `lambda-${service}`);
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'dist'), { recursive: true });

await build({
  entryPoints: [entry],
  outfile: join(stage, 'dist', 'lambda.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['@aws-sdk/*', 'pg-native'],
  sourcemap: false,
  logLevel: 'info',
});

const zipPath = resolve(out);
mkdirSync(dirname(zipPath), { recursive: true });
rmSync(zipPath, { force: true });
execFileSync('zip', ['-q', '-r', zipPath, 'dist'], { cwd: stage });
console.log(`Wrote ${zipPath}`);
