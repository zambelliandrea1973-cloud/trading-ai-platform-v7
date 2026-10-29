---
name: Native account reporting scope
description: Keep whole-account Axi readings separate from BERTO-specific performance and historical rejection evidence.
---

Show verified Axi DEMO account values read-only in the BERTO comparison, but never treat whole-account balance, equity or margin as BERTO 1's assigned capital or performance. Do not infer BERTO open P&L from equity minus balance.

**Why:** The user explicitly requested broker-provided parameters instead of unavailable placeholders. The same account may contain other strategies, manual activity or credit; account equity is not strategy equity.

**How to apply:** Identify account-wide values as such and provide observation times. Strategy open P&L needs fresh, complete BERTO-scoped native position evidence. Missing or expired evidence stays unavailable, not zero. Keep verified realized results separate.

Distinguish current execution state, positively identified read timeouts, and historical broker/preflight rejections. A historical permission refusal does not establish current terminal permissions.

**Why:** The user asked why BERTO 1 was always in execution error; persisted transport failures and old rejected requests can outlast the condition that produced them.

**How to apply:** Preserve raw causes and error times, show last successful broker evidence, and expose stored rejection reasons. Do not call an order timeout a read timeout or retry an uncertain trade. A generic preflight refusal without a recorded MT5 code does not establish a precise broker cause.
