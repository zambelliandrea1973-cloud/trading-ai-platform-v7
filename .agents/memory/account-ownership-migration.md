---
name: Account ownership migration policy
description: Preserve historical attribution evidence and native bot risk limits when integrating account-scoped persistence.
---

An account registry identifies the owned account, not a default bot strategy.
Keep strategy and risk controls in their existing bot-specific contexts.
Introducing the registry must not silently expand a bot from one operating
account/position slot to several concurrent ones.

**Why:** The upstream account-schema proposal predates the native bots and would
otherwise replace newer risk controls or assign a default strategy to existing
history. A Git integration is not authorization to change trading behavior.

**How to apply:** Preserve existing native owner/account/device bindings and
singleton limits. Keep ambiguous legacy records unassigned and excluded from
account results; require explicit ownership and original-account evidence before
attribution. Do not infer a historical account from the current UI selection,
the latest heartbeat, or the fact that only one account exists.

The user explicitly approved keeping the two historical records without
verifiable attribution separate, preserved and excluded from account results.

**Why:** The user chose to keep them separate rather than supply an attribution.
