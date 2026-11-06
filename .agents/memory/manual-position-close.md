---
name: Manual position close
description: Rules for confirmed, per-bot closure and post-close pause behavior.
---

Require confirmation before closing a selected bot's position, and leave that bot paused after closure so it cannot immediately re-enter.

**Why:** the user chose pausing after closure to prevent immediate re-entry; broker execution and internal PAPER must remain separate.

**How to apply:** BERTO 1 uses its existing owner-scoped MT5 stop/close and reconciliation path. Internal PAPER exits require a later fresh, verified Axi quote, record the engine's existing P&L and cost rules, cancel pending internal entries, and remain paused. PAPER paths must never send MT5 orders.
