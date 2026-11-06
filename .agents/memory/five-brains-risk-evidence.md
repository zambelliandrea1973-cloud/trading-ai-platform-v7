---
name: Five Brains risk evidence
description: Evidence and sizing rules for missing or stale Five Brains PAPER risk controls.
---

Use only timestamped MT5 observations and verified Five Brains PAPER book or closed-trade records for risk measurements. Missing measures stay unavailable; never substitute zero or a guessed baseline. If one or more essential controls are unavailable, halve the PAPER entry size. A control that is structurally inapplicable, such as portfolio correlation for a one-position portfolio, is shown separately and does not count as missing evidence.

**Why:** A fresh quote cannot establish a normal spread, and a quote-based PAPER fill does not establish broker slippage. Treating absent evidence as a safe zero would overstate the controls.

**How to apply:** Preserve each check's source, observation time, and freshness. Keep spread/slippage unavailable until verified observations support a real baseline; do not send broker orders to manufacture PAPER measurements.
