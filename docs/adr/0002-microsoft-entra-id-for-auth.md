# ADR 0002: Microsoft Entra ID for Authentication

**Date:** 2026-11-27
**Status:** Accepted

## Context

The organization uses Microsoft 365. Staff already have M365 identities. A separate username/password system would create a parallel identity store to maintain and another password for staff to manage.

## Decision

Use Microsoft Entra ID (Azure Active Directory) as the OIDC provider for all authenticated access. No separate credential store. App-level roles (marketing_manager, volunteer, admin) are stored in a local shadow table, since Entra group management requires a paid tier that may not be in scope.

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
