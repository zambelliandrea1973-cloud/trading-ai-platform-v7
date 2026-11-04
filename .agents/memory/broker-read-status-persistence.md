---
name: Broker read-status persistence
description: Concurrency and safety rules for persisted operational broker-read outcomes.
---

Persist broker data-read outcomes with an atomic write for only the endpoint that just completed. Legacy transport uses one operational row per mode; outbound transport must isolate the selected device and its bound account. Do not replace an entire in-memory snapshot in storage.

**Why:** Separate API processes can complete protected broker reads at the same time. A whole-snapshot replacement can silently reset another endpoint's newer outcome to `unknown`, making outage context disappear after restart.

**How to apply:** Keep only safe status categories and timestamps in the persistent record, update the relevant endpoint through an upsert, and load a missing record as all-unknown. Any later expansion must preserve one operational record per transport scope and the same endpoint-specific update rule.

Read outcomes belong to the adapter that actually performed and normalized the read, including background workers and shared-feed quote consumers. Empty positions/history arrays are successful reads. A new device/account scope must never inherit the legacy global status.

**Why:** Recording only protected HTTP page reads left successful background reads invisible, so the owner saw “NON ANCORA VERIFICATO” while the terminal had already returned valid data.

**How to apply:** Track both success and categorized failure at the actual read boundary, preserve endpoint-specific writes, and keep device contact separate from a successful MT5 health check. A fresh PC poll is not MT5 readiness or permission to trade.