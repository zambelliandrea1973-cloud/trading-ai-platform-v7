---
name: Bot operational evidence
description: Keep operational ledger facts separate from data freshness and failure detection.
---

Keep the last verified operational phase and recorded exposure separate from feed health. A recent scheduler attempt is not a recent quote, and an open position must not disappear behind a timeout label.

**Why:** The user reported bots alternating between scheduled waits, monitoring, and technical data waits. Reusing one status for both concepts obscures actual exposure and makes scheduled inactivity look like a fault.

**How to apply:** Use actual verified quote clocks for freshness, never backfill them from cycle or mark timestamps. Preserve the ten-second price limit. Show first failure detection as time since detection, not proof of uninterrupted outage. Missing historical evidence remains unavailable. Scheduled waits require no new entry reads; exposure and unresolved orders still require monitoring.

An unresolved submission is possible exposure, not a verified open position.

**Why:** The owner found ANDREA10 displaying a position with no data when its retained intent was uncertain and native reads did not confirm any strategy position.

**How to apply:** Keep uncertain intents visible for reconciliation without counting them as confirmed positions. An empty native snapshot alone must not manufacture a closure, erase the intent, or authorize resending it.

Keep assigned-terminal alignment, PC heartbeat, and verified quote delivery as separate facts. When a previously seen bridge misses contact, show a recovery state for ten minutes after heartbeat expiry while its existing bounded retries continue. Keep new entries blocked until each bot has a fresh, verified quote; only then report the source as recovered. A server cannot restart a stopped PC-side bridge.

**Why:** The owner asked for no contradictory or stale operating status and a ten-minute recovery period for transient Axi bridge interruptions, without trading on old prices.

**How to apply:** Derive contact recovery from the persisted PC last-seen timestamp. Never treat that heartbeat, terminal assignment, or recent scheduler cycle as evidence of a fresh Axi quote. Preserve the ten-second quote limit and escalate only after the ten-minute recovery period, except for explicit identity, authorization, or contract mismatches that must fail closed.

Read-only reporting must project existing broker evidence, not run the execution
reconciliation routine to refresh the dashboard.

**Why:** Reconciliation may legitimately update native protections. Calling it
from a report would turn viewing data into a broker-side change, outside the
owner's read-only reporting request.

**How to apply:** Keep reporting freshness and missing-data handling separate
from the execution lifecycle; stale evidence becomes explicitly unavailable.
