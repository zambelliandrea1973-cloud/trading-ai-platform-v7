---
name: Managed database publish schema
description: Why standalone SQL migrations are not equivalent to the managed PostgreSQL publish schema flow.
---

For a Replit-managed PostgreSQL database, treat the ORM schema as the source of truth for tables and columns; do not make application correctness depend on a standalone SQL trigger merely applied to development. Keep application-level records append-only when results must not be rewritten. Do not add migration commands to a deployment build or startup script.

**Why:** The managed Publish flow compares development and production schemas, but a standalone SQL trigger or custom dev-side migration is not guaranteed to transfer as part of the supported schema diff. The development database can then enforce a rule that production does not.

**How to apply:** When adding DEMO or other immutable records, verify that data preservation is enforced by the application's write paths and ORM schema. Treat any extra SQL-only protection as optional defense in depth, and consult the database skill before proposing production migration steps.

Before declaring a schema-dependent feature ready to publish, verify that its schema changes exist in the actual development database, not only in the ORM source.

**Why:** Publishing compares actual database schemas. Unapplied development changes can leave a successful production build querying columns that neither database contains.

**How to apply:** Apply the normal development schema flow, inspect the resulting production diff for data loss, and only then request publishing.

Do not force a broad schema push when an additive feature exposes unrelated destructive drift. Preserve deployed optional columns and represent existing single-column primary keys consistently with PostgreSQL introspection.

**Why:** An additive BERTO change exposed a proposed deletion of a populated legacy column and a needless primary-key replacement. Naming the same single-column table-level key did not resolve the warning; representing it as an inline primary key did, without changing the database constraint.

**How to apply:** Inspect both development and production metadata before publishing. Correct preservation-oriented ORM drift, then require a clean diff; do not use force or silently delete unrelated data.

Do not assume development schema push orders a new column before a composite primary key that references it.

**Why:** The installed schema-push tooling attempted a not-null/key alteration before adding the new default-filled column, failing on an otherwise additive, data-preserving change.

**How to apply:** When extending a key, validate migration ordering with existing rows, not just a fresh empty schema. Safely stage additive development changes if necessary; production still uses the supported Publish schema diff, never a custom startup migration.

For BERTO profile separation, enforce the non-null user/profile pair with a unique index rather than a replacement composite primary key.

**Why:** Publish also orders replacement primary keys before new columns; staging development alone does not fix production ordering. Unique indexes are created after columns and support the same conflict targets. The tooling still flags removal of the old primary key as potential data loss, even when its SQL contains no truncation.

**How to apply:** Inspect the actual Publish statements, test upgrades with populated legacy tables in an isolated database, and explicitly verify preservation. Never accept data overwrite or truncation to dismiss the warning.