---
name: BERTO 5 entry window
description: User-approved BERTO 5 range and entry-window adjustment.
---

For future BERTO 5 GBPUSD entries, use the 00:00–07:59 range, require the 08:00 opening candle to be inside that range, and allow the first breakout from 08:00 until 13:00 exclusive. Preserve the existing daily-direction filters, 3-pip buffer, opposite-break cancellation, risk, stop and exit behavior. Do not retroactively alter open positions.

**Why:** The user asked to add two hours to the former 09:00–12:00 entry window, split evenly as one hour before and after. The former 00:00–08:59 range and 09:00 opening rule prevented valid entries in the new 08:00–09:00 interval, so the user approved moving those range references one hour earlier too.

**How to apply:** Keep the strategy identity stable and version the changed rules. Keep the server evaluation, profile description, and Italian/English UI summary in sync.
