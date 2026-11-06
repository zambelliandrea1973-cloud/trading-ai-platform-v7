---
name: Andrea9 MT5 swap risk
description: Conservative interpretation of native MT5 swap modes when sizing Andrea9's internal PAPER entries.
---

Andrea9 may reserve only native swap costs whose units and currency are verified. Convert foreign-currency costs through a fresh visible MT5 FX quote; never count positive swap as extra risk budget. Model annual-interest modes as an explicitly labeled 360-day PAPER estimate, not a promise of future rollover costs. Reopening modes stay blocked because they alter position lifecycle, not just swap cost. Missing rates, stale conversions, unsupported modes and unverified stop-loss calculations fail closed with distinct reasons.

**Why:** Andrea9's first paper candidates were rejected because the Axi index contract used a swap mode outside the bridge's small set of supported modes. Treating missing conversion as zero could understate its exposure; silently modeling daily reopening as a regular holding could misrepresent strategy behavior.

**How to apply:** Preserve exact MT5 `swap_mode`, rate, source/deposit currencies and conversion evidence in read-only risk diagnostics. Confirm enum units against the official MQL5 reference. Do not relax the approved signal, stop, size or risk limits to make a candidate pass.
