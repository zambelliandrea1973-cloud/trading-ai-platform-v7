---
name: BERTO usage-guide interpretation
description: Ambiguities in the v4.50 guide that must not silently change the intended default strategy.
---

Interpret the v4.50 guide's explicit parameter table and detailed trailing section ahead of generic references to “stop and take profit”: the default trailing mode has no fixed TP; TP30 belongs only to the optional disabled-trailing mode.

**Why:** The guide mixes generic TP wording with a precise no-fixed-TP default. Treating every phrase literally would introduce a contradictory fixed exit and change the strategy.

**How to apply:** In future compliance work, distinguish defaults from optional modes and clarify underspecified rules rather than importing older retest/TP behavior. The guide mentions suffix proximity without defining its full numeric rule.

Do not treat the guide's reported backtest results or its existence as evidence of validated broker operation.

**Why:** The guide itself says its author had not compiled or tested the EA on MT4 and requires subsequent demo validation.

**How to apply:** Keep algorithm checks, simulation results, terminal compatibility and actual execution evidence separate; never use quoted guide returns as the platform's verified performance.