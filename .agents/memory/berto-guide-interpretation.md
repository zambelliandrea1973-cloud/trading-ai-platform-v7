---
name: BERTO usage-guide interpretation
description: Ambiguities in the v4.50 guide that must not silently change the intended default strategy.
---

Interpret the v4.50 guide's explicit parameter table and detailed trailing section ahead of generic references to “stop and take profit”: the default trailing mode has no fixed TP; TP30 belongs only to the optional disabled-trailing mode.

**Why:** The guide mixes generic TP wording with a precise no-fixed-TP default. Treating every phrase literally would introduce a contradictory fixed exit and change the strategy.

**How to apply:** In future compliance work, distinguish defaults from optional modes and compare the guide with the original EA source instead of treating omissions as prohibitions. The subsequently supplied MQL4 source resolves suffix proximity and explicitly specifies a 0.2-point trailing increment; the zero-trailing TP is measured from the level, not from entry.

When the guide and original EA disagree, record the conflict and preserve safety rather than certifying either as fully equivalent.

**Why:** The source has concrete behavior omitted or contradicted by the guide, including an equality boundary for the range filter and a tolerance for missing M1 bars. It also includes potentially unprotected-order fallback and pre-fill candle extrema; copying these would reproduce defects rather than establish safe conformity.

**How to apply:** Resolve deliberate strategy choices separately from broker safety and data-quality defects. Reading source is not evidence of compilation, MT5 portability or terminal execution.

Do not treat the guide's reported backtest results or its existence as evidence of validated broker operation.

**Why:** The guide itself says its author had not compiled or tested the EA on MT4 and requires subsequent demo validation.

**How to apply:** Keep algorithm checks, simulation results, terminal compatibility and actual execution evidence separate; never use quoted guide returns as the platform's verified performance.