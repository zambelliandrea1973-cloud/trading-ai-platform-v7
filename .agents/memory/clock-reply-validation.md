---
name: Clock verification and response latency
description: Distinguish real clock skew from the time spent waiting for a bridge response.
---

Validate an incoming heartbeat against the local clock when the response arrives, not when its request began.

**Why:** The outbound Windows bridge can legitimately reply several seconds after a request starts. Its freshly generated, correct UTC heartbeat then appears to be in the future relative to the request-start time. This is independent of Italy/New York daylight-saving changes.

**How to apply:** Cover both a delayed response with synchronized clocks and an actual future-dated heartbeat. Preserve the clock-skew and quote-freshness limits; do not increase them to compensate for network or queue latency. Keep request duration separate from the time used to validate the returned timestamp.

Finalize a verification's completion clock on every outcome, including early failures. Perform slow ledger/history/candle reads before the final short-lived feed proof.

**Why:** An MT4 check took longer than its diagnostic freshness window. Request-start timestamps made it appear expired immediately, while later history reads could age an otherwise valid quote before delivery.

**How to apply:** Keep completion time separate from heartbeat, account and quote observation times. Revalidate original evidence at completion; do not renew its timestamps or relax freshness limits to conceal latency.

Apply a read-verification freshness policy through the full normalization path, without changing strategy/order defaults.

**Why:** A source check declared ten-second quote validity while its nested normalizer silently enforced two seconds; all provider failures looked identical to a candle-read failure.

**How to apply:** Pass an explicit read-only verification purpose, retain stricter execution rules, and expose only closed, sanitized failure-stage codes so quote errors are not mislabeled as missing candles.

Do not replace a failed outbound health check with a generic clock error while discarding its cause. Preserve timeout causes through the BERTO recovery path so only the existing bounded quick retries apply; a genuinely future-dated heartbeat remains a hard block.

**Why:** A timeout was being mislabeled as an unverifiable clock and bypassed the existing short recovery path, while the same generic message also obscured real clock-protocol failures.

**How to apply:** When health validation fails, surface its precise reason and keep nested `OutboundReadTimeoutError` causes available to recovery logic. Never retry a true clock-skew/protocol failure as if it were a transient timeout.

Health diagnostics shown to users or saved as diagnostic audit text must use a closed set of codes and fixed messages, never the bridge's original message or payload. Keep extended IT/EN explanations behind Info.

**Why:** Bridge failures can contain private device/account identifiers or paths. The user explicitly required distinguishing timeout, future heartbeat, expired proof and invalid protocol without exposing that data.

**How to apply:** Retain original causes only inside server-side errors for recovery classification. Do not serialize them, infer reasons from arbitrary bridge text, or put raw bridge text inside an Info dialog as a substitute for sanitization.
