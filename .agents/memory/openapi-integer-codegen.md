---
name: OpenAPI codegen compatibility
description: Compatibility constraints between generated Zod clients and the installed workspace packages.
---

Use `type: number` for numeric API fields that do not need strict integer validation in the generated client.

**Why:** The current Orval/Zod generation path emits `zod.int()` for OpenAPI `integer`, but the installed Zod package does not expose that API, so the generated library fails to typecheck.

**How to apply:** Before declaring an OpenAPI field as `integer`, confirm that the generated Zod output typechecks; otherwise use `number` and enforce whole-number semantics at the server boundary if needed.

When endpoint query parameters are added, regenerate the clients through the package codegen command rather than invoking Orval directly.

**Why:** The generator can emit same-named Zod parameter schemas and TypeScript model types, causing a barrel-export collision.

**How to apply:** Use the repository’s codegen command, which normalizes those generated schema names before the library typecheck.

Generated Zod schemas for OpenAPI `date-time` query parameters expect `Date` values even though Express supplies query values as strings.

**Why:** The generated query schema uses `z.date()` rather than coercion, so directly parsing `req.query` rejects valid ISO date-time strings.

**How to apply:** Convert single string date-time query values to `Date` before `safeParse`; keep malformed values invalid and verify the endpoint with an HTTP-level test.

Give mutation request bodies a named component schema rather than an inline object.

**Why:** Inline bodies can generate both a Zod value and a TypeScript type with the same operation-derived `*Body` name. The workspace's barrel re-exports then fail, even through the normal codegen command.

**How to apply:** Reference a distinct named `*Input` component for new mutation payloads and verify the generated library typecheck. Do not patch generated output by hand.