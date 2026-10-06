---
name: Shared-source isolation
description: Why public schedule sharing must not extend to broker or symbol-specific gateway context.
---

Shared calendar coverage is not shared trading context. A public release
schedule can be reused across assets, but broker/account data and a gateway's
symbol-specific outputs must remain isolated.

**Why:** The same official timetable applies to multiple assets; this does not
establish that their broker state or processed gateway inputs are equivalent.
The owner requested less repeated calendar work without weakening that boundary.

**How to apply:** Choose cache scope from the source's actual semantics, not just
matching URLs. Never reset a source verification clock on reuse, and briefly
cache failed checks to avoid a retry flood while preserving missing-data WAIT.
Do not extend shared-source caching to retained news text: news is private,
temporary and discarded after interpretation.
