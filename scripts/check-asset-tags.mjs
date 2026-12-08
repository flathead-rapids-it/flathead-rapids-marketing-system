// READ ONLY. Compares media_assets.tags (JSON copy) with the asset_tags links, and counts photos whose
// rating or name_sort is still NULL (the rating and name sorts stay off until both counts are 0).
// Run it after go-live and then weekly. To fix drift, run: node scripts/backfill-asset-tags.mjs --step tags --apply
//   node scripts/check-asset-tags.mjs --dsql <endpoint>
// Exit code 1 when the copies differ. Runs as the database admin, with your AWS sign-in. Needs: npm run build.
import { createDb } from '../packages/db/dist/index.js';
import { checkAssetTags } from './lib/backfill-asset-tags.mjs';

const i = process.argv.indexOf('--dsql');
const endpoint = i > 0 ? process.argv[i + 1] : undefined;
if (!endpoint) {
  console.error('Usage: node scripts/check-asset-tags.mjs --dsql <endpoint>');
  process.exit(2);
}
const db = createDb({ DSQL_ENDPOINT: endpoint, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
try {
  const r = await checkAssetTags({ db });
  console.log(JSON.stringify(r, null, 2));
  if (r.mismatched_assets) {
    console.error(`\n${r.mismatched_assets} photos have JSON tags and links that differ.`);
    process.exitCode = 1;
  }
} finally {
  await db.end?.();
}
