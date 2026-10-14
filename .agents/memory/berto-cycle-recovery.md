---
name: BERTO cycle recovery
description: Atomic strategy checkpoints versus independently durable broker effects after interruptions.
---

Treat candle progress, first-touch state and favorable extremes as one whole-cycle checkpoint. Prefer reconstructing verified native candles from the previous complete checkpoint over saving partially processed progress.

**Why:** A protection failure can occur after earlier candles were processed. Saving only the advanced cursor skips those candles on recovery and can omit first touches or favorable extremes. A failed cycle can nevertheless have already produced broker-confirmed effects; rolling back strategy calculations cannot undo those effects.

**How to apply:** Keep working strategy state detached from the failure-recovery snapshot until the complete cycle succeeds. Reconcile native broker evidence and the unique order ledger before reconstructing candles. Preserve historical-entry restrictions and uncertain-order no-resubmission safeguards; never interpret a strategy-state rollback as permission to resend an entry.
