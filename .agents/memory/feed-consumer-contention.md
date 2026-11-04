---
name: Feed consumer contention
description: Keep frequent strategy reads from blocking market-feed publication.
---

Frequent consumers of the shared Axi feed must not renew persisted demand with a write on every poll. Keep routine reads non-locking while the exact persisted subscription has sufficient remaining demand, and renew it periodically.

**Why:** Bot polling can contend with the feed publisher on the same rows. Production showed fresh quotes on arrival but publication gaps exceeding the approved ten-second quote lifetime; publication latency was also high. This is a contributor to address, not proof of a complete root cause.

**How to apply:** Preserve exact owner/account/contract/risk-parameter subscription binding and revalidate sample freshness on every consumption. A demand renewal must never renew a quote timestamp or hide a failed publication.

Keep quote updates separate from native candle history in the persistence fast path. Reusing an acknowledged history must not reconstruct or resend the full history to PostgreSQL on each tick.

**Why:** Production's seven streams carried roughly 2.6 MB of reconstructed JSON into a publication despite the PC already sending history deltas. Removing consumer writes alone did not eliminate data-expiry waits.

**How to apply:** Maintain atomic quote/history associations and the original broker clocks. Preserve the exact PC-acknowledged history across native queue fallbacks. During rolling Publish, a legacy writer's self-contained full payload must take precedence over historical data left by a newer writer; fail closed on version mismatches.

Do not treat a short pause from an active PC publisher as a reason to enqueue another full-history read immediately. Recovery grace and quote validity are independent; expired prices must remain rejected while recovery is deferred.

**Why:** After separating persistence, production publication responses were typically subsecond but ingress gaps still reached fourteen seconds. Queue recovery reads share MT5 with the publisher and have priority there, so aggressive recovery can add contention. This is a plausible contributor, not proof that all ingress gaps originate in queue contention.

**How to apply:** Preserve legacy queue recovery when the publisher is genuinely silent or reports failure. Verify both sides: no extra queue reads during the grace period, and no consumption of stale prices during that period. Judge effectiveness only after production measurement.

Do not infer the deployed bridge's actual queue length, PC processing times, or number of simultaneous requests from code paths, priorities, or earlier narrative summaries.

**Why:** The user explicitly clarified that these measurements are not verified for the published version. Architectural findings establish possible contention, not measured saturation or a proven cause of data gaps.

**How to apply:** Identify acquisition paths remotely from the code first. Evaluate one shared MT5 acquisition flow distributing market data to the BERTO strategies while eliminating redundant reads; preserve the approved ten-second limits and stale-data order blocking. Real queue behavior requires bridge measurements or attributable logs, not additional phone checks.

Before changing outbound architecture, prioritize measuring poll receipt, handle start, handle end and result acknowledgment. Faster polling alone must not move congestion from the server to the PC.

**Why:** The user explicitly requires evidence of whether processing or result delivery delays subsequent polls before implementing an independent result sender. The current priority is the outbound cycle, not BERTO strategy changes.

**How to apply:** Any later concurrency change needs bounded capacity, expiry checks and command traceability. Orders retain a separate serialized path and no automatic retries after an uncertain outcome. Preserve both ten-second limits, stale-data entry blocking, strategies and existing positions.

Preparing diagnostics is not permission to activate them, update or restart the Windows bridge, or publish a release.

**Why:** The user approved preparing only the diagnostics before deciding on an outbound architecture change.

**How to apply:** Keep diagnostic activation explicitly separate from preparation. Do not represent local tests as measurements of the operational PC, and do not make diagnostics a reason to force an update or re-pairing.
