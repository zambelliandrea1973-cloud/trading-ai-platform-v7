---
name: BERTO 10 PAPER policy
description: Approved scope and evidence boundary for Respinta stop + Rottura 15.
---

BERTO 10 implements the attached v1.20 Respinta stop + Rottura 15 guide as an independent internal PAPER simulation on shared verified market data. It is not Andrea9 or a replacement for any existing BERTO. LIVE must remain disabled.

**Why:** The user requested a separate simulated comparison method while leaving existing bots independent.

**How to apply:** Keep its capital, signals and recorded results separate. Its recorded closed outcomes may inform Five Brains; Andrea9 may display them as evidence only, never add them to its P&L or copy its signals. Missing required native market data must block the affected operation rather than use fabricated candles or guide backtest figures.

The user subsequently authorized integrating an independent BERTO 10 Axi DEMO channel, closing the outgoing bots' DEMO positions and pausing BERTO 1 and ANDREA10 in DEMO while retaining their PAPER simulations and the shared feed for all bots.

**Why:** The user requested «portiamo berto 10 in demo axi e mettiamo in pausa berto1 e andrea10 lasciandoli lavorare solo in simulazione» and confirmed «chiudiamo le posizioni e integriamo berto 10 in demo axi».

**How to apply:** This supersedes the PAPER-only restriction for BERTO 10 development. Keep DEMO identity, consent, reconciliation and performance separate from PAPER and other bots. Confirm native closures rather than changing database positions to closed. Preserve the data service and existing simulations. Integration authorization does not mean the new channel is implemented, installed or activated; publishing and Windows installation remain separate steps.

The later user request in [Adaptive PAPER learning](adaptive-paper-learning.md) supersedes the evidence-only intent for Andrea9: the requested direction now includes adapting its own entry parameters from BERTO outcomes. This does not authorize copying signals or pooling P&L.

Use the user's RespintaStop_Rottura15 v1.20 PDF and corresponding MQ4 as the strategy references for the native port, rather than asking the user to select an invented late-entry variant.

**Why:** When offered a choice between skipping an already-passed entry and waiting for a return, the user instead directed «verifica sul pdf respintastop_rottura15_v120.pdf e respintastop_rottura15_qqq_sp500_v120.mq4».

**How to apply:** Resolve behavior against both original attachments before implementing. Distinguish anticipatory LIMIT placement, missed-touch/retest rules and pre-armed reversal STOPs from reconstructed PAPER fills. Preserve native safety and disclose any necessary departure from the MT4 source; the guide is not proof of MT5 compatibility.
