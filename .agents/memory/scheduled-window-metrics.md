---
name: Scheduled-window metrics
description: Interpretation rules for historical DEMO scheduled-window outcome counts.
---

Count only explicitly scheduled windows that were attempted within the stated period. Do not infer that a window never scheduled or a historical row with no recorded outcome lacked data.

`WAIT_DATA` is an engine readiness status, not proof that market data was absent. Scheduler exceptions must be counted separately from `WAIT_DATA`; legacy or unrecognized outcomes stay unclassified.

**Why:** Scheduled evaluations can wait on verification or other readiness conditions, and exceptions can be stored as a wait status for the current schedule. Reporting either as confirmed missing market data would overstate what the evidence shows.

**How to apply:** Keep the period and attempted-window scope visible, preserve separate outcome categories, and label `WAIT_DATA` as a status rather than a verified data gap.
