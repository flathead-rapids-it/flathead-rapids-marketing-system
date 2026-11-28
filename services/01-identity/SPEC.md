# Service: Identity & Roles

## Purpose

Single source of truth for who is authenticated and what they can do. All other services validate tokens issued by this service's Entra ID tenant.

## Auth provider

**Microsoft Entra ID (Azure Active Directory)**. The org's existing M365 tenant is the OIDC provider. No separate user database is needed for authentication — Entra owns credentials.

A local shadow record per user stores app-level roles that Entra does not manage.

## Roles

| Role | Who | Capabilities |
|------|-----|-------------|
| `admin` | IT / board | Full access to all services and settings |
| `marketing_manager` | Marketing staff | Create/approve campaigns, publish, view all analytics |
| `volunteer` | Coaches, parents with M365 account | Upload media (authenticated path), view own uploads |
| `anonymous` | Anyone | Upload media (anonymous path), no other access |

## API Endpoints

```
GET  /auth/login          → redirect to Entra ID OIDC flow
GET  /auth/callback       → handle Entra callback, issue session JWT
GET  /auth/me             → return current user profile + roles
POST /auth/logout         → invalidate session

GET  /users               → list users (admin only)
GET  /users/:id           → get user profile
PATCH /users/:id/roles    → update roles (admin only)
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
ENTRA_CLIENT_SECRET=
JWT_SECRET=
ALLOWED_REDIRECT_URIS=
```

## Phase

Phase 1
