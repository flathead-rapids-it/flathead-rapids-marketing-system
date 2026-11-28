#!/usr/bin/env node
// Read-only check of the Entra app registration against what this repo needs.
// Needs the Azure CLI, signed in to the right tenant (az login).
//
//   node scripts/check-entra.mjs <tenant-id> <client-id> [--with-sign-in-test]
//
// --with-sign-in-test also asks the CLI for a real access token for the API and
// runs it through the same verifier our services use. The token is never printed.
// (The Azure CLI app must be allowed to request our scope for this; if it is not,
// the test says so. The browser page at /debug covers the same ground.)

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const [tenantId, clientId, ...flags] = process.argv.slice(2);
if (!tenantId || !clientId) {
  console.error('Usage: node scripts/check-entra.mjs <tenant-id> <client-id> [--with-sign-in-test]');
  process.exit(2);
}

const ROLES = ['volunteer', 'marketing_manager', 'admin'];
const SCOPE = 'access_as_user';
const results = [];
const add = (level, label, detail = '') => results.push({ level, label, detail });

function az(args) {
  try {
    return execFileSync('az', [...args, '--only-show-errors'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const msg = String(e.stderr || e.message).trim().split('\n').slice(-3).join(' ');
    const err = new Error(msg);
    err.az = true;
    throw err;
  }
}
const azJson = (args) => JSON.parse(az([...args, '-o', 'json']));

// ---- Are we signed in to the right tenant?
try {
  const acct = azJson(['account', 'show']);
  if (acct.tenantId?.toLowerCase() === tenantId.toLowerCase()) add('PASS', 'Azure CLI is signed in to the right tenant', acct.user?.name);
  else add('FAIL', 'Azure CLI is signed in to a different tenant', `${acct.tenantId} (expected ${tenantId})`);
} catch (e) {
  add('FAIL', 'Azure CLI is not signed in', e.message);
  report();
}

// ---- The app registration
let app;
try {
  app = azJson(['ad', 'app', 'show', '--id', clientId]);
} catch (e) {
  add('FAIL', 'Could not read the app registration', e.message);
  report();
}

const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

add(app.signInAudience === 'AzureADMyOrg' ? 'PASS' : 'FAIL', 'Single tenant only', `signInAudience = ${app.signInAudience}`);

const ver = app.api?.requestedAccessTokenVersion;
add(ver === 2 ? 'PASS' : 'FAIL', 'Issues version 2 access tokens', `requestedAccessTokenVersion = ${ver ?? 'null'}${ver === 2 ? '' : ' (set it to 2 in the manifest)'}`);

add((app.identifierUris ?? []).some((u) => eq(u, `api://${clientId}`)) ? 'PASS' : 'FAIL', 'Application ID URI is api://<client id>', (app.identifierUris ?? []).join(', ') || '(none)');

const scope = (app.api?.oauth2PermissionScopes ?? []).find((s) => s.value === SCOPE);
add(scope?.isEnabled ? 'PASS' : 'FAIL', `Scope ${SCOPE} exists and is enabled`, scope ? `type = ${scope.type}` : '(missing)');

const haveRoles = (app.appRoles ?? []).filter((r) => r.isEnabled).map((r) => r.value);
const missingRoles = ROLES.filter((r) => !haveRoles.includes(r));
add(missingRoles.length === 0 ? 'PASS' : 'FAIL', 'App roles exist (volunteer, marketing_manager, admin)', missingRoles.length ? `missing: ${missingRoles.join(', ')}` : haveRoles.join(', '));

const redirects = app.spa?.redirectUris ?? [];
add(redirects.includes('http://localhost:3000') ? 'PASS' : 'FAIL', 'Single-page-app redirect URL includes http://localhost:3000', redirects.join(', ') || '(none)');
const nonLocal = redirects.filter((u) => !u.startsWith('http://localhost'));
add(nonLocal.length ? 'PASS' : 'WARN', 'Live portal URL is registered', nonLocal.join(', ') || 'none yet. Add it before going live.');

const implicit = app.web?.implicitGrantSettings ?? {};
add(!implicit.enableAccessTokenIssuance && !implicit.enableIdTokenIssuance ? 'PASS' : 'FAIL', 'Implicit grant is off (not needed with PKCE)');

add(!app.isFallbackPublicClient ? 'PASS' : 'WARN', 'Public client flows are off (not needed)', `isFallbackPublicClient = ${app.isFallbackPublicClient ?? 'null'}`);

const selfAccess = (app.requiredResourceAccess ?? []).find((r) => eq(r.resourceAppId, clientId));
add(scope && selfAccess?.resourceAccess?.some((a) => eq(a.id, scope.id)) ? 'PASS' : 'FAIL', 'App is allowed to request its own scope (API permissions)');

// ---- The enterprise application (service principal): consent and role assignments
let sp;
try {
  sp = azJson(['ad', 'sp', 'show', '--id', clientId]);
  add('PASS', 'Enterprise application exists');
} catch (e) {
  add('FAIL', 'No enterprise application (service principal) for this app', e.message);
}

if (sp) {
  add(sp.appRoleAssignmentRequired ? 'PASS' : 'WARN', 'Assignment required (only assigned people can sign in)', `appRoleAssignmentRequired = ${sp.appRoleAssignmentRequired}`);

  try {
    const grants = azJson(['rest', '--method', 'GET', '--url', `https://graph.microsoft.com/v1.0/oauth2PermissionGrants?$filter=clientId eq '${sp.id}' and resourceId eq '${sp.id}'`]).value ?? [];
    const ok = grants.some((g) => g.consentType === 'AllPrincipals' && (g.scope ?? '').split(' ').includes(SCOPE));
    add(ok ? 'PASS' : 'FAIL', `Admin consent granted for ${SCOPE}`, ok ? '' : 'In the app: API permissions, Grant admin consent');
  } catch (e) {
    add('WARN', 'Could not read consent grants', e.message);
  }

  try {
    const assigned = azJson(['rest', '--method', 'GET', '--url', `https://graph.microsoft.com/v1.0/servicePrincipals/${sp.id}/appRoleAssignedTo`]).value ?? [];
    const roleName = (id) => (app.appRoles ?? []).find((r) => eq(r.id, id))?.value ?? '(default access)';
    const people = assigned.map((a) => `${a.principalDisplayName} (${roleName(a.appRoleId)})`);
    add(people.length ? 'PASS' : 'FAIL', 'At least one person is assigned a role', people.join('; ') || 'nobody yet. Enterprise applications, Users and groups');
    const noRole = assigned.filter((a) => roleName(a.appRoleId) === '(default access)');
    if (noRole.length) add('WARN', 'Some assignments have no role (they would be screened like the public)', noRole.map((a) => a.principalDisplayName).join(', '));
  } catch (e) {
    add('WARN', 'Could not read role assignments', e.message);
  }
}

// ---- Optional: a real access token through our real verifier
if (flags.includes('--with-sign-in-test')) {
  try {
    const jwt = az(['account', 'get-access-token', '--tenant', tenantId, '--scope', `api://${clientId}/${SCOPE}`, '--query', 'accessToken', '-o', 'tsv']).trim();
    const here = dirname(fileURLToPath(import.meta.url));
    const { verifyToken } = createRequire(import.meta.url)(join(here, '..', 'packages', 'auth-middleware', 'dist', 'index.js'));
    const user = await verifyToken(jwt, { tenantId, clientId });
    const isTeam = user.roles.some((r) => ROLES.includes(r));
    add('PASS', 'Real sign-in passes our server-side verifier', `oid ${user.oid}`);
    add(isTeam ? 'PASS' : 'FAIL', 'The signed-in user has a team role', `roles = [${user.roles.join(', ')}]`);
  } catch (e) {
    add('WARN', 'Could not run the real sign-in test', e.message.slice(0, 300));
  }
}

report();

function report() {
  const icon = { PASS: '✓ PASS', WARN: '! WARN', FAIL: '✗ FAIL' };
  for (const r of results) console.log(`${icon[r.level]}  ${r.label}${r.detail ? `\n         ${r.detail}` : ''}`);
  const count = (l) => results.filter((r) => r.level === l).length;
  console.log(`\n${count('PASS')} passed, ${count('WARN')} warnings, ${count('FAIL')} failed`);
  process.exit(count('FAIL') ? 1 : 0);
}
