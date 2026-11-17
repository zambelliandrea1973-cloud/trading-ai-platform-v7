---
name: Manual position close
description: Rules for confirmed, per-bot closure and post-close pause behavior.
---

Require confirmation before closing a selected bot's position, and leave that bot paused after closure so it cannot immediately re-enter.

**Why:** the user chose pausing after closure to prevent immediate re-entry; broker execution and internal PAPER must remain separate.

**How to apply:** BERTO 1 uses its existing owner-scoped MT5 stop/close and reconciliation path. Internal PAPER exits require a later fresh, verified Axi quote, record the engine's existing P&L and cost rules, cancel pending internal entries, and remain paused. PAPER paths must never send MT5 orders.

For the planned MT4/MT5 dashboard controls, OFF stops new entries and cancels only that bot's pending broker orders; it does not close open positions. Closing a position is a separate, explicitly confirmed command.

**Why:** the user selected this behavior to prevent pending entries from activating after a bot is switched off, while keeping position closure manual.

**How to apply:** Scope cancellations to the selected bot and account, reconcile the broker result before reporting success, and never close open positions as an implicit effect of OFF. Continue managing existing positions (stops, take profit, trailing) while OFF. A confirmed manual close leaves that bot paused to prevent immediate re-entry.
