---
name: Managed database constraint introspection
description: Avoid unsafe repeated schema diffs for composite owner/account references with the pinned PostgreSQL introspector.
---

Use an actual UNIQUE constraint, not a unique index, as the target of a
composite ownership foreign key. Keep referenced columns in physical table
order, and define short explicit foreign-key and composite-primary-key names.

**Why:** The pinned PostgreSQL schema introspector omits indexes referenced by
foreign keys and reads UNIQUE constraint columns in physical table order.
A logically equivalent reversed order can therefore generate repeated DROP/
ADD operations; PostgreSQL also truncates identifiers longer than 63 bytes.
Blindly repeating schema push or forcing it is not a safe repair.

**How to apply:** For a new owner/account registry, declare owner before the
account identifier and use the same column order in the composite UNIQUE and
foreign keys. Inspect a subsequent dry diff for the changed tables. Treat
unrelated legacy constraint churn separately; never force a production diff
or drop populated tables to hide introspection problems.
