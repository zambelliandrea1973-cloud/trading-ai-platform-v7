---
name: BERTO 10 PAPER policy
description: Approved scope and evidence boundary for Respinta stop + Rottura 15.
---

BERTO 10 implements the attached v1.20 Respinta stop + Rottura 15 guide as an independent internal PAPER simulation on shared verified market data. It is not Andrea9 or a replacement for any existing BERTO. It must never send broker orders or enable LIVE.

**Why:** The user requested a separate simulated comparison method while leaving existing bots independent.

**How to apply:** Keep its capital, signals and recorded results separate. Its recorded closed outcomes may inform Five Brains; Andrea9 may display them as evidence only, never add them to its P&L or copy its signals. Missing required native market data must block the affected operation rather than use fabricated candles or guide backtest figures.

The later user request in [Adaptive PAPER learning](adaptive-paper-learning.md) supersedes the evidence-only intent for Andrea9: the requested direction now includes adapting its own entry parameters from BERTO outcomes. This does not authorize copying signals or pooling P&L.
