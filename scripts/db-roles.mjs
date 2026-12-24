// Creates one limited database role per service and ties it to that service's AWS roles.
// Run as admin, once per environment, after migrations:
//   node scripts/db-roles.mjs --dsql <endpoint> --account <aws-account-id> [--prefix frys-staging]
//   (ads, after the API runs as frys_ads_api: add --ads-api-cutover yes to take its sign-in off frys_ads)
// Then set db_service_roles = true in Terraform so each service signs in with its own role.
import { createDb } from '../packages/db/dist/index.js';
import { planRoles, planAdsApiCutover, applyRoles } from './lib/db-roles.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]]] : pairs), [])
);
if (!args.dsql || !args.account) {
  console.error('Usage: node scripts/db-roles.mjs --dsql <endpoint> --account <aws-account-id> [--prefix frys-staging]');
  process.exit(1);
}

// --ads-api-cutover: only after the ads API Lambda runs as frys_ads_api. Takes its sign-in away from frys_ads (review H3).
const steps = args['ads-api-cutover'] === 'yes'
  ? planAdsApiCutover({ accountId: args.account, prefix: args.prefix ?? 'frys-staging' })
  : planRoles({ accountId: args.account, prefix: args.prefix ?? 'frys-staging' });
const db = createDb({ DSQL_ENDPOINT: args.dsql, DSQL_USER: 'admin', DB_POOL_MAX: '1' });
try {
  await applyRoles(db, steps, console.log);
  console.log(`\nDone. ${steps.length} steps.`);
} finally {
  await db.end?.();
}
