---
name: BERTO 5 break-even stop
description: User-approved break-even protection for future GBPUSD Asia simulation trades.
---

Only new BERTO 5 / GBPUSD Asia PAPER trades arm a stop at their entry after the position has first made a favorable excursion. If price returns to entry, close the simulated trade before its scheduled session exit. Do not retroactively alter positions that were already open when this rule was introduced. This does not authorize broker orders.

**Why:** The user requested early closure on return to the purchase/entry price, then chose to apply the change only to future trades.

**How to apply:** Persist a per-position rule marker so old open positions retain their original stop; mark the close distinctly as a break-even stop. Be clear that commission, spread, and slippage can make net results slightly negative even at the entry price.
