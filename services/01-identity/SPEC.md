# Service: Identity & Roles

## Purpose

Single source of truth for who is authenticated and what they can do. All other services validate tokens issued by this service's Entra ID tenant.

## Auth provider

**Microsoft Entra ID (Azure Active Directory)**. The org's existing M365 tenant is the OIDC provider. No separate user database is needed for authentication — Entra owns credentials.

Roles are Entra app roles, carried in the token's `roles` claim. No local table decides a role. The `users` table and `/users` routes below are legacy and unused (nothing fills the table). Settings > Users and roles (`/roles/*`, docs/users-and-roles.md) reads and changes the Entra assignments through Microsoft Graph.

## Roles

| Role | Who | Capabilities |
|------|-----|-------------|
| `admin` | IT / board | Full access to all services and settings |
| `marketing_manager` | Marketing staff | Create/approve campaigns, publish, view all analytics |
| `volunteer` | Coaches, parents with M365 account | Upload media (authenticated path), view own uploads |
| `anonymous` | Anyone | Upload media (anonymous path), no other access |

## API Endpoints

```
GET  /auth/me             → return current user profile + roles

GET  /users               → legacy, unused: reads the empty users table (admin only)
GET  /users/:id           → legacy, unused
PATCH /users/:id/roles    → legacy, unused: writes the users table, which nothing reads

GET    /roles/status              → is Microsoft Graph connected, and are changes switched on (admin only)
GET    /roles/assignments         → who holds which role, from Entra (admin only)
GET    /roles/users?q=            → find a person to give a role (admin only)
PUT    /roles/assignments         → give a person exactly one role (admin only)
DELETE /roles/assignments/:id     → take a person's role away (admin only)
GET    /roles/audit               → the last 50 role changes (admin only)
```

## JWT claims

Every JWT issued contains:

```json
{
  "oid": "<entra-object-id>",
  "email": "user@flatheadrapids.com",
  "name": "Display Name",
  "roles": ["marketing_manager"],
  "iat": 1234567890,
  "exp": 1234567890
}
```

`oid` is the user key in every service and database column. Never use `sub`: Entra gives each app registration a different `sub` for the same person. Never use `email` or `preferred_username` as a key either, because both can change.

## Shared middleware

Publish an `auth-middleware` package (npm or PyPI, internal) that every other service imports to validate JWTs. Services never implement their own token validation.

## Dependencies

- Microsoft Entra ID tenant (M365)
- Entra App Registration (one per environment: dev, staging, prod) — this is the only Azure dependency in the stack

## Environment variables

```
ENTRA_TENANT_ID=
ENTRA_CLIENT_ID=
JWT_SECRET=
```

## Phase

Phase 1
