---
name: Managed database publish schema
description: Why standalone SQL migrations are not equivalent to the managed PostgreSQL publish schema flow.
---

For a Replit-managed PostgreSQL database, treat the ORM schema as the source of truth for tables and columns; do not make application correctness depend on a standalone SQL trigger merely applied to development. Keep application-level records append-only when results must not be rewritten. Do not add migration commands to a deployment build or startup script.

**Why:** The managed Publish flow compares development and production schemas, but a standalone SQL trigger or custom dev-side migration is not guaranteed to transfer as part of the supported schema diff. The development database can then enforce a rule that production does not.

**How to apply:** When adding DEMO or other immutable records, verify that data preservation is enforced by the application's write paths and ORM schema. Treat any extra SQL-only protection as optional defense in depth, and consult the database skill before proposing production migration steps.