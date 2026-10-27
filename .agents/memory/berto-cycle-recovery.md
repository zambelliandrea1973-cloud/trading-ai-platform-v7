---
name: BERTO cycle recovery
description: Atomic strategy checkpoints versus independently durable broker effects after interruptions.
---

Treat candle progress, first-touch state and favorable extremes as one whole-cycle checkpoint. Prefer reconstructing verified native candles from the previous complete checkpoint over saving partially processed progress.

**Why:** A protection failure can occur after earlier candles were processed. Saving only the advanced cursor skips those candles on recovery and can omit first touches or favorable extremes. A failed cycle can nevertheless have already produced broker-confirmed effects; rolling back strategy calculations cannot undo those effects.

**How to apply:** Keep working strategy state detached from the failure-recovery snapshot until the complete cycle succeeds. Reconcile native broker evidence and the unique order ledger before reconstructing candles. Preserve historical-entry restrictions and uncertain-order no-resubmission safeguards; never interpret a strategy-state rollback as permission to resend an entry.

Manual recovery after a PC outage must remain available when DEMO authorization is still enabled but broker data is unavailable. Resuming connectivity is not the same as starting a new trading/reporting period.

**Why:** The user repeatedly requested an actionable restart while the interface remained stuck in data waiting. Treating an enabled authorization as proof of functioning execution left the recovery control disabled.

**How to apply:** Permit an explicit, confirmed retry without resetting the existing trading period. Preserve DEMO-account verification, exclusive execution and unresolved-order protections. Distinguish development-preview fixes from the published Windows app; refreshing the published page cannot install unpublished changes.
