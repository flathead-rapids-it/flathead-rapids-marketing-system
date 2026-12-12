# ADR 0002: Microsoft Entra ID for Authentication

**Date:** 2026-11-27
**Status:** Accepted

## Context

The organization uses Microsoft 365. Staff already have M365 identities. A separate username/password system would create a parallel identity store to maintain and another password for staff to manage.

## Decision

Use Microsoft Entra ID (Azure Active Directory) as the OIDC provider for all authenticated access. No separate credential store. App-level roles (admin, marketing_manager, volunteer) are Entra **app roles** on the app registration. A person gets one when an admin assigns it to them (or to a group, on a tier that allows group assignment) under Enterprise applications > FRYS Marketing > Users and groups. Entra puts it in the sign-in token's `roles` claim, and every service and the portal read only that claim (`packages/auth-middleware`, `packages/web-auth`). There is no local role table that decides anything.

**Update 2026-12-12:** the first version of this ADR said roles were kept in a local shadow table. The code never did that. The `users` table (identity migration 001) and the routes `GET /users`, `GET /users/:id` and `PATCH /users/:id/roles` exist but nothing fills the table, nothing in the portal calls them, and nothing reads them to allow or refuse a request. Settings > Users and roles (docs/users-and-roles.md) shows and changes the Entra assignments through Microsoft Graph.

## Consequences

**Good:**
- Zero credential management for the organization; staff use existing M365 login
- MFA inherited from M365 policy
- No password reset flows to build
- Entra's audit log covers all sign-ins

**Bad:**
- Requires Azure App Registration setup per environment
- Staff without M365 accounts (e.g., seasonal volunteers) need guest accounts in Entra, or the anonymous upload path
- Token expiry and refresh must be handled correctly in every service

## Mitigation

- Publish a shared `auth-middleware` package for token validation
- Use short-lived JWTs (1 hour) with silent refresh via OIDC session
- Anonymous upload path covers non-M365 contributors without needing Entra guest accounts for media submission
