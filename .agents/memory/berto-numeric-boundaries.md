---
name: BERTO numeric boundary verification
description: Operational decimal thresholds need boundary tests with realistic decimal prices, separately from terminal evidence.
---

Verify BERTO's agreed decimal boundaries using non-integer price examples and both LONG and SHORT paths, not just convenient integer fixtures. A displayed equality must not conceal a decision made on a slightly smaller binary floating-point intermediate.

**Why:** Verification reproduced a mathematically exact 1.3% range accepted as below threshold and an exact 0.2-point trailing improvement rejected in both directions, despite the existing test suite passing. This is numerical robustness, not permission to change the strategy thresholds.

**How to apply:** Include exact equality and adjacent cases when changing range filters or minimum trailing increments. Keep the agreed values unchanged and choose a precision policy deliberately. Software tests still do not establish native Axi signal correctness or terminal order behavior.