---
name: Clerk test identity
description: Programmatic test sessions can use an effective backend identity different from the visible Clerk user.
---

For programmatic Clerk tests, establish the effective authenticated identity before creating DEMO entitlement fixtures. Do not assume the visible Clerk user identifier is the identity selected by the API.

**Why:** A generated test session had a custom userId claim different from its standard subject and visible Clerk user. Granting the visible identity produced persistent 403s; granting the effective test identity restored the BERTO endpoints without an application change.

**How to apply:** Compare only nonsecret decoded identity claims and the server's identity selection; never log tokens or cookies. Scope fixtures and cleanup to the effective test identity. A test-session reload failure alone is not proof of a product login regression.

Do not assume the programmatic Clerk test helper accepts custom session-claim overrides.

**Why:** Its documented sign-in helper did not expose a `sessionClaims` option; requesting a fabricated fixture identity did not change the effective authenticated user.

**How to apply:** Obtain the effective nonsecret identity from the tester before granting temporary development entitlements, keep that same test user for continuations, and clean up only those fixture permissions afterward.
