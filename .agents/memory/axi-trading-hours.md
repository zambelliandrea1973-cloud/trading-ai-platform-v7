---
name: Axi trading hours
description: Broker-hours checks used to avoid unnecessary bot entry-data reads.
---

Use the mapped instrument's Axi trading schedule, not the underlying exchange's cash session, as the boundary for deferring entry-only market reads. The public Axi schedule is a fallback: if a symbol is unrecognized, keep reading, and if a position is open, preserve its monitoring reads.

**Why:** Axi CFD hours differ from the underlying exchange session. The public schedule says the connected trading platform prevails when its hours differ, and the MetaTrader5 Python API does not expose weekly symbol-session windows.

**How to apply:** Defer only entry-analysis reads for a recognized Axi product when its published session is closed and the strategy has no open position. Do not alter strategy rules, quote freshness limits, signal expiry, or position protections.
