---
name: MT5 minute closure
description: Native closed-bar availability can lag the wall-clock minute even with a fresh executable quote.
---

At a minute rollover, a previous-minute tick can still satisfy the five-second
freshness limit while MT5 continues treating that minute's candle as forming.
Wall-clock closure alone is not proof that the terminal's closed-bar reader
includes it.

**Why:** Production showed a UTC range-boundary rejection with a fresh
previous-minute tick and native history ending one minute earlier than the
wall-clock request. The failure is not evidence of a broken timezone conversion.

**How to apply:** Use both the verified native tick clock and current UTC time
when choosing the last eligible closed candle. Process the deferred candle once
it is closed; never hide missing history, fabricate candles, or weaken full
session coverage and the five-second quote limit.
