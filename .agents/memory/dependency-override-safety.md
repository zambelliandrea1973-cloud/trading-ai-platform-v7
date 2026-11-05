---
name: Dependency override safety
description: Keep transitive vulnerability fixes within the major versions supported by their parent packages.
---

`pnpm audit --fix` can generate open-ended `>=` overrides from a patched minimum. The package manager may resolve a newer major that satisfies that override but violates a parent's supported range.

**Why:** An automatic remediation selected newer major versions for transitive packages, creating avoidable compatibility risk even though the audit became clean.

**How to apply:** Inspect override and lockfile changes after audit remediation. Prefer a patched version within the existing major, pin it explicitly, then reinstall and rerun the audit and relevant tests.
