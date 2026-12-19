// Bundles one service's Lambda handler into a zip that AWS Lambda can run.
// Usage: node scripts/package-lambda.mjs <service-dir> <out.zip> [entry]
//   e.g. node scripts/package-lambda.mjs 03-media-guard build/guard.zip          (event handler, src/lambda.ts)
//        node scripts/package-lambda.mjs 02-media-ingest build/ingest-api.zip api (web API, src/api.ts)
// The zip holds one file, dist/<entry>.js (the handler Terraform points at).
// The AWS SDK v3 ships inside the nodejs22 Lambda runtime, so it is left out.
// Native packages (sharp) are left out of the bundle too and installed for linux/arm64
// into the zip's node_modules (see lib/native-deps.mjs).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, existsSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NATIVE_PACKAGES, nativeInstallArgs } from './lib/native-deps.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [service, out, entryName = 'lambda'] = process.argv.slice(2);
if (!service || !out) {
  console.error('Usage: node scripts/package-lambda.mjs <service-dir> <out.zip> [entry]');
  process.exit(1);
}

if (!/^[a-z-]+$/.test(entryName)) {
  console.error(`Bad entry name: ${entryName}`);
  process.exit(1);
}
const entry = join(root, 'services', service, 'src', `${entryName}.ts`);
if (!existsSync(entry)) {
  console.error(`No Lambda handler at ${entry}`);
  process.exit(1);
}

const stage = join(root, 'build', `lambda-${service}-${entryName}`);
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'dist'), { recursive: true });

await build({
  entryPoints: [entry],
  outfile: join(stage, 'dist', `${entryName}.js`),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['@aws-sdk/*', 'pg-native', ...NATIVE_PACKAGES],
  sourcemap: false,
  logLevel: 'info',
});

const servicePkg = JSON.parse(readFileSync(join(root, 'services', service, 'package.json'), 'utf8'));
// Install only the native packages this entry actually loads (the playback Lambda has no use for sharp).
const bundled = readFileSync(join(stage, 'dist', `${entryName}.js`), 'utf8');
const used = Object.fromEntries(Object.entries(servicePkg.dependencies ?? {}).filter(([name]) => !NATIVE_PACKAGES.includes(name) || bundled.includes(`require("${name}")`)));
const installArgs = nativeInstallArgs({ ...servicePkg, dependencies: used });
if (installArgs) {
  writeFileSync(join(stage, 'package.json'), '{"private":true}');
  execFileSync('npm', installArgs, { cwd: stage, stdio: 'inherit' });
}

// The Reel render draws overlay text, stamps and frames from files shipped beside dist/ (services/<service>/assets: fonts, SVGs).
const assets = join(root, 'services', service, 'assets');
const withAssets = entryName === 'reel-lambda' && existsSync(assets);
if (withAssets) cpSync(assets, join(stage, 'assets'), { recursive: true });

const zipPath = resolve(out);
mkdirSync(dirname(zipPath), { recursive: true });
rmSync(zipPath, { force: true });
execFileSync('zip', ['-q', '-r', zipPath, 'dist', ...(withAssets ? ['assets'] : []), ...(installArgs ? ['node_modules'] : [])], { cwd: stage });
console.log(`Wrote ${zipPath}`);
