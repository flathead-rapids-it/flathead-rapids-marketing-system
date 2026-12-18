# Settings > Users and roles

An admin-only screen in the Marketing portal (Settings). It shows who holds which portal role, and lets an admin give or take away a role. Roles live in Microsoft Entra as app roles of the "FRYS Marketing" app; this screen reads and changes those Entra assignments through Microsoft Graph. It keeps no copy of them.

Built. It reads Entra once steps 1 to 4 are done (done for this tenant on 2026-12-13). Role changes are on in code and work once step 5 is done. Until then the screen says "Role changes are not enabled." and nothing else in the portal changes.

## How it fits together

```
Portal (admin) -> API Gateway -> identity Lambda -> Microsoft Graph -> Entra
                                    |                (app-only, separate app registration)
                                    +-> role_audit table (who, what, when)
```

- Code: `services/01-identity/src/routes/roles.ts` (guards, audit, rate limit), `services/01-identity/src/graph.ts` (Graph client), `apps/marketing-portal/components/UsersRoles.tsx` (screen).
- Why the identity service: it is the service for roles, and it has its own Lambda and IAM role. The Graph credential is therefore reachable from that one Lambda, not from the media-ingest Lambda that also takes anonymous uploads.
- Admin check: the shared `requireAuth(config, 'admin')` from `@frys/auth-middleware` (the same check the other services use), not a hand-written copy.
- Server-side rules, whatever the screen does: only the three roles of this app (ids read from Entra, never hard-coded); people only, groups are managed in Entra; an admin cannot remove their own admin role; the last admin cannot be removed; the audit row is written BEFORE Entra is called (if it cannot be written, nothing changes); 10 changes a minute per admin; same role twice changes nothing; no token, secret or Graph error text reaches the browser.
- Settings (identity Lambda): `GRAPH_CLIENT_ID`, `GRAPH_AUTH` (`federated` or `secret`), `ROLES_WRITE_ENABLED` (`true` to allow changes), and, in `secret` mode only, `GRAPH_CLIENT_SECRET` from Secrets Manager. Terraform variables: `roles_graph_client_id`, `roles_graph_auth`, `roles_write_enabled` (all empty or off by default).

## Why a NEW app registration and not the existing "FRYS Marketing" app

| | New confidential app "FRYS Marketing Roles" (recommended) | Add permissions to "FRYS Marketing" (client `cd4481f6-...`) |
|---|---|---|
| What it is | Used only by the identity Lambda. No sign-in pages, no redirect URIs. | A public client (browser, no secret). Every user's token comes from it. |
| Can it hold a credential and use app permissions? | Yes: a federated credential (no secret) or a certificate/secret. | Not without adding a credential to an app whose job is public sign-in. |
| Blast radius if misused | Only what it was granted. Reachable only from the Lambda role named in the federated credential. | The same app is in every browser, and its settings (redirect URIs, roles) are what sign-in trusts. A mistake there hits both sign-in and tenant permissions. |
| Consent | Tenant admin consent (the owner). | Tenant admin consent, on the sign-in app. |
| Undo | Delete the app: sign-in is untouched. | Remove permissions from the sign-in app. |

Delegated permissions (the admin's own token) look safer because nothing has standing power, but they fit this build badly:
- Microsoft requires the signed-in user to also hold an Entra directory role such as Application Administrator or Cloud Application Administrator, so a portal admin without one gets refused ([appRoleAssignedTo create](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-post-approleassignedto?view=graph-rest-1.0)).
- Calling Graph straight from the browser would put the guards (own admin, last admin, audit, rate limit) in the browser. Passing the admin's token to the server needs on-behalf-of, which needs a confidential app anyway.
So: a new confidential app, application permissions, with every guard on the server.

## Permissions (least privilege)

| Need | Permission (application) | Source |
|---|---|---|
| List who holds a role (`GET /servicePrincipals/{id}/appRoleAssignedTo`), read the app's role ids | `Application.Read.All` | [list appRoleAssignedTo](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-list-approleassignedto?view=graph-rest-1.0) |
| Show name and email, and search people | `User.ReadBasic.All` (display name, mail, userPrincipalName only) | [permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference) |
| Add or remove a role (`POST` and `DELETE` on `appRoleAssignedTo`) | `AppRoleAssignment.ReadWrite.All` and `Application.Read.All` | [create](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-post-approleassignedto?view=graph-rest-1.0), [delete](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-delete-approleassignedto?view=graph-rest-1.0) |
| Show members of groups | Not used. Group rows show the group only. Would need `GroupMember.Read.All` and nested groups do not get the role anyway. | [assign access](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/assign-user-or-group-access-portal) |

**The risk of the write permission.** Microsoft's own warning: permissions that grant authorization, such as `AppRoleAssignment.ReadWrite.All`, "allow an application to grant additional privileges to itself, other applications, or any user", including application permissions to any API, Microsoft Graph included ([permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference)). Whoever controls this app can make themselves Global Administrator. Our code only ever calls the one app and the three role ids, but that is a limit of our code, not of the permission. If the identity Lambda role or its code were taken over, the permission would be a path to the whole tenant.

`Application.ReadWrite.All` is not a way out: it also allows managing app role assignments (except Graph's own) and managing credentials. `Application.ReadWrite.OwnedBy` may narrow the write to apps this app owns; Microsoft lists it for other calls but not for `appRoleAssignedTo` create, so that is **unconfirmed** and worth a test by the owner before relying on it.

**Recommendation, in two phases (each its own owner decision):**
1. **Read only** (`Application.Read.All` + `User.ReadBasic.All`). Low risk: it can read apps and basic profiles, nothing else. This gives the "Users and roles" view.
2. **Change roles** (`AppRoleAssignment.ReadWrite.All`). Only if the owner accepts the risk above for the convenience of not opening Entra. With one or two admins, doing assignments in Entra (four clicks) is a fair choice, and the screen stays read only. If chosen, keep these limits: federated credential tied to the one Lambda role, no secret; `ROLES_WRITE_ENABLED` is off by default; review the app's sign-in log in Entra now and then.

## How the app proves who it is

Preferred: **workload identity federation, no secret.** The identity Lambda asks AWS STS for a short-lived signed token (`GetWebIdentityToken`, audience `api://AzureADTokenExchange`, 5 minutes). Entra trusts it through a federated credential of the type "Other issuer" and swaps it for a Graph token ([AWS outbound identity federation](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_outbound_getting_started.html), [Entra: create a trust](https://learn.microsoft.com/en-us/entra/workload-id/workload-identity-federation-create-trust), [client credentials with a federated credential](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow)). Nothing to leak or rotate. **Unconfirmed live:** that Entra accepts the AWS issuer, and the exact `sub` value (role ARN or session ARN). If the first call fails with "no matching federated identity record" (AADSTS70021), Entra's message shows the `sub` it received; put that into the credential.

Fallback: **client secret** in Secrets Manager (`secret` mode). Terraform makes an empty secret; the owner stores the value from their own terminal. Nobody reads it back.

## Steps for the owner ("needs you")

Nothing here was done by the build. Use a tenant admin account (Privileged Role Administrator or Global Administrator can approve consent). `<APP>` is the new app's client ID.

**1. Make the app (needs you).** Creates an empty app and its enterprise application. Undo: `az ad app delete --id <APP>`.
```
az login --tenant de158bbe-c4f1-44a8-b774-7eee2ce4da72
az ad app create --display-name "FRYS Marketing Roles" --sign-in-audience AzureADMyOrg --query appId -o tsv
az ad sp create --id <APP>
```

**2. Read permissions and consent (needs you).** Adds the two read permissions (Microsoft Graph, application type) and approves them for the tenant. Undo: `az ad app permission delete --id <APP> --api 00000003-0000-0000-c000-000000000000` (or delete the app).
```
az ad app permission add --id <APP> --api 00000003-0000-0000-c000-000000000000 \
  --api-permissions 9a5d68dd-52b0-4cc2-bd40-abcf44ac3a30=Role 97235f07-e226-4f63-ace3-39588e11d3a1=Role
az ad app permission admin-consent --id <APP>
```
(ids: `Application.Read.All`, `User.ReadBasic.All`, from the Microsoft permissions reference. In the portal: Entra admin center > App registrations > FRYS Marketing Roles > API permissions > Add > Microsoft Graph > Application permissions > Grant admin consent.)

**3. Proof of identity (needs you).** Pick one.

*3a. Federated, no secret (recommended).* The first command turns the feature on for the AWS account and prints the issuer URL (undo: `aws iam disable-outbound-web-identity-federation`). The credential file ties the app to the identity Lambda role. Undo: `az ad app federated-credential delete --id <APP> --federated-credential-id aws-identity-lambda`.
```
aws iam enable-outbound-web-identity-federation
aws iam get-outbound-web-identity-federation-info
aws lambda get-function-configuration --function-name <name>-identity-api --query Role --output text
```
Then save as `cred.json` (issuer and role ARN from the commands above) and run:
```
{ "name": "aws-identity-lambda", "issuer": "<issuer URL>", "subject": "<role ARN>", "audiences": ["api://AzureADTokenExchange"] }
az ad app federated-credential create --id <APP> --parameters cred.json
```

*3b. Client secret.* Run from your own terminal. The value goes straight into Secrets Manager and is never shown or pasted. Undo: `az ad app credential delete --id <APP> --key-id <id>`.
```
az ad app credential reset --id <APP> --append --display-name roles-screen --years 1 --query password -o tsv \
  | aws secretsmanager put-secret-value --secret-id <name from: terraform output graph_client_secret_name> --secret-string file:///dev/stdin
```

**4. Turn it on (needs you, or tell the worker the app id).** In `infra/terraform/terraform.tfvars` set `roles_graph_client_id = "<APP>"` and `roles_graph_auth = "federated"` (or `"secret"`), then plan and apply. Undo: set `roles_graph_client_id = ""`.

**5. Allow role changes (needs you, one command, accepted risk).** The code and the setting are already on (`roles_write_enabled` defaults to true). Until you do this, Microsoft refuses every change and the screen says "Role changes are not enabled." Nothing else breaks. The screen works the moment consent is given: no deploy, no restart (the next change fetches a new token).

Run with a tenant admin. `<APP>` = `9e1f8c63-8287-4d1e-989b-4c4b2ffaa3a9`.
```
az ad app permission add --id <APP> --api 00000003-0000-0000-c000-000000000000 --api-permissions 06b708a9-e830-4db3-a914-8e69da51d44f=Role
az ad app permission admin-consent --id <APP>
```
Undo (takes effect when the current token expires, up to 1 hour; delete the app for an instant stop): `az ad app permission delete --id <APP> --api 00000003-0000-0000-c000-000000000000 --api-permissions 06b708a9-e830-4db3-a914-8e69da51d44f`, then `az ad app permission admin-consent --id <APP>`. To switch the screen back to read only: `roles_write_enabled = false` and apply.

Why this permission: Microsoft lists `AppRoleAssignment.ReadWrite.All` (plus `Application.Read.All`, already granted) as the least privileged application permission to create, and `AppRoleAssignment.ReadWrite.All` alone to delete, an `appRoleAssignedTo` ([create](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-post-approleassignedto?view=graph-rest-1.0), [delete](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-delete-approleassignedto?view=graph-rest-1.0), checked 2026-12-18). There is no narrower one for this call. The permission itself can grant any role of any app; the code limits it: it only calls `/servicePrincipals/{this app}/appRoleAssignedTo`, only with the three role ids read from this app (`admin`, `marketing_manager`, `volunteer`), only for people (never groups or other apps), and refuses any other value before calling Microsoft.

## What changes can do

- Add: Add person, search by name or email, pick, role, confirm, 8 s Undo. Change: Manage, new role, Save (adds the new role first, then removes the old one). Remove: Manage, Remove role.
- The screen sends the role it showed. If it changed meanwhile, the server answers "changed, reload".
- Same role twice changes nothing. You cannot remove your own admin; the last admin stays; 10 changes a minute; each change is in the audit list.

## Contractors (guests)

Guests show with a Guest tag and their real email, and have a Guests filter. Making a guest an admin needs an extra confirm (the server also needs `confirm_guest_admin`). Invite steps and offboarding: `.review/contractor-access-research.md`.

Also check in Entra: the FRYS Marketing app roles are `admin`, `marketing_manager`, `volunteer`, enabled, and (to give roles to people) allowed for Users/Groups.

## What a person sees

A role change shows for that person after they sign out and sign in again, because the role is copied into their sign-in token. Microsoft can also lag a few minutes before the list here shows a recent change ([note on the list page](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-list-approleassignedto?view=graph-rest-1.0)). The screen applies a finished change to its own list at once.

## The old `users` table and routes

`users` (identity migration 001), `GET /users`, `GET /users/:id` and `PATCH /users/:id/roles` are unused: nothing fills the table, the portal does not call them, nothing authorizes from them. They are left in place. Recommendation for the owner to decide separately: remove the three routes first (no data involved), then drop the empty table in a later migration after a look at it. Nothing was deleted.
