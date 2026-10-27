---
name: Clock verification and response latency
description: Distinguish real clock skew from the time spent waiting for a bridge response.
---

Validate an incoming heartbeat against the local clock when the response arrives, not when its request began.

**Why:** The outbound Windows bridge can legitimately reply several seconds after a request starts. Its freshly generated, correct UTC heartbeat then appears to be in the future relative to the request-start time. This is independent of Italy/New York daylight-saving changes.

**How to apply:** Cover both a delayed response with synchronized clocks and an actual future-dated heartbeat. Preserve the clock-skew and quote-freshness limits; do not increase them to compensate for network or queue latency. Keep request duration separate from the time used to validate the returned timestamp.

Do not replace a failed outbound health check with a generic clock error while discarding its cause. Preserve timeout causes through the BERTO recovery path so only the existing bounded quick retries apply; a genuinely future-dated heartbeat remains a hard block.

**Why:** A timeout was being mislabeled as an unverifiable clock and bypassed the existing short recovery path, while the same generic message also obscured real clock-protocol failures.

**How to apply:** When health validation fails, surface its precise reason and keep nested `OutboundReadTimeoutError` causes available to recovery logic. Never retry a true clock-skew/protocol failure as if it were a transient timeout.
