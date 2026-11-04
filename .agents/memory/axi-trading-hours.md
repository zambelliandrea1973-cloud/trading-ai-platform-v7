---
name: Axi trading hours
description: Broker-hours checks used to avoid unnecessary bot entry-data reads.
---

Use the mapped instrument's Axi trading schedule, not the underlying exchange's cash session, as the boundary for deferring entry-only market reads. The public Axi schedule is a fallback: if a symbol is unrecognized, keep reading, and if a position is open, preserve its monitoring reads.

**Why:** Axi CFD hours differ from the underlying exchange session. The public schedule says the connected trading platform prevails when its hours differ, and the MetaTrader5 Python API does not expose weekly symbol-session windows.

**How to apply:** Defer only entry-analysis reads for a recognized Axi product when its published session is closed and the strategy has no open position. Do not alter strategy rules, quote freshness limits, signal expiry, or position protections.

Use the Axi contract calendar for BERTO 5/6 presentation too, rather than inferring tradability from the US cash-market opening.

**Why:** The user reported never seeing these morning entry windows become active. The NASDAQ cash-calendar badge could mask a valid morning CFD window. Public Axi GBPUSD/USTECH ordinary hours already accommodate the configured strategy windows, so moving entries to the cash open would change the strategies without solving the display mismatch.

**How to apply:** Keep the strategy window distinct from broker availability, and preserve existing positions' stored exits. Label public weekly schedules as ordinary hours, not live account-session verification; special closures and holidays still require account-specific confirmation.
