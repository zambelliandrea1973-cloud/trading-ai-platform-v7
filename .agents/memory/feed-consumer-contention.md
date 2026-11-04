---
name: Feed consumer contention
description: Keep frequent strategy reads from blocking market-feed publication.
---

Frequent consumers of the shared Axi feed must not renew persisted demand with a write on every poll. Keep routine reads non-locking while the exact persisted subscription has sufficient remaining demand, and renew it periodically.

**Why:** Bot polling can contend with the feed publisher on the same rows. Production showed fresh quotes on arrival but publication gaps exceeding the approved ten-second quote lifetime; publication latency was also high. This is a contributor to address, not proof of a complete root cause.

**How to apply:** Preserve exact owner/account/contract/risk-parameter subscription binding and revalidate sample freshness on every consumption. A demand renewal must never renew a quote timestamp or hide a failed publication.
