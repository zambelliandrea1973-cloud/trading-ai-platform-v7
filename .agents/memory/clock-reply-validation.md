---
name: Clock verification and response latency
description: Distinguish real clock skew from the time spent waiting for a bridge response.
---

Validate an incoming heartbeat against the local clock when the response arrives, not when its request began.

**Why:** The outbound Windows bridge can legitimately reply several seconds after a request starts. Its freshly generated, correct UTC heartbeat then appears to be in the future relative to the request-start time. This is independent of Italy/New York daylight-saving changes.

**How to apply:** Cover both a delayed response with synchronized clocks and an actual future-dated heartbeat. Preserve the clock-skew and quote-freshness limits; do not increase them to compensate for network or queue latency. Keep request duration separate from the time used to validate the returned timestamp.
