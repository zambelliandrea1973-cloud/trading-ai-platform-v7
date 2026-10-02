---
name: BERTO numeric boundary verification
description: Operational decimal thresholds need boundary tests with realistic decimal prices, separately from terminal evidence.
---

Verify BERTO's agreed decimal boundaries using non-integer price examples and both LONG and SHORT paths, not just convenient integer fixtures. A displayed equality must not conceal a decision made on a slightly smaller binary floating-point intermediate.

**Why:** Verification reproduced a mathematically exact 1.3% range accepted as below threshold and an exact 0.2-point trailing improvement rejected in both directions, despite the existing test suite passing. This is numerical robustness, not permission to change the strategy thresholds.

**How to apply:** Include exact equality and adjacent cases when changing range filters or minimum trailing increments. Keep the agreed values unchanged and choose a precision policy deliberately. Software tests still do not establish native Axi signal correctness or terminal order behavior.

Use exact comparisons of incoming decimal prices and settings for the range cutoff and minimum trailing step. Do not introduce a broad epsilon or round percentages before deciding; genuinely lower values must remain lower even if display rounding shows the threshold.

**Why:** Rounding would fix the reproduced equality cases by also moving legitimate near-boundary observations across the cutoff. The user authorized correcting numerical defects, not changing the strategy's thresholds.

**How to apply:** Preserve existing display/stop output precision separately from decision comparisons. Exercise non-integer prices, fractional existing stops, custom thresholds and scientific notation, plus immediately adjacent values.