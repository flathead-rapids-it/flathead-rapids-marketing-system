# ADR 0001: Service-Oriented Architecture

**Date:** 2026-11-27
**Status:** Accepted

## Context

Flathead Rapids Youth Soccer needs a marketing system with many capabilities: media management, consent tracking, campaign planning, multi-channel publishing, and analytics. Building this as a single application would couple all these concerns together and require the whole system to be ready before anything ships.

## Decision

Build the system as a set of independent services. Each service:
- Owns its own database
- Exposes a versioned REST API
- Communicates with other services via API calls or events on a shared event bus
- Can be deployed, scaled, and replaced independently

## Consequences

**Good:**
- Each service can be built and shipped on its own timeline (phased roadmap)
- A failure in one service (e.g., Channel Publisher) does not take down others (e.g., Media Catalog)
- Different services can be built with different technology if the team's needs change
- Services can be tested in isolation

**Bad:**
- More operational complexity than a monolith: more deployments, more network calls, more places for things to fail
- Requires discipline on API contracts and event schemas; breaking changes must be versioned

## Mitigation

- Start with simple REST APIs and a single event bus; do not add complexity until a service needs it
- Use OpenAPI 3.1 to define and version every API
- Document all event schemas in this repo under `docs/events/`
