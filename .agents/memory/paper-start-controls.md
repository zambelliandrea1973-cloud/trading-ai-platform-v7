---
name: PAPER start controls
description: User-approved behavior for starting internal simulations versus broker commands.
---

Start internal PAPER simulations immediately when the user clicks **Avvia**. Keep a direct **Avvia tutte le simulazioni** control for the BERTO PAPER copies; start each through its assigned source and preserve each bot's saved capital. Report partial failures per method. Andrea9 and ANDREA10 PAPER starts are also direct.

**Why:** The user explicitly asked that clicking start begin the simulation without another confirmation and that the bulk-start command be restored. These are internal simulations, not broker orders.

**How to apply:** Keep explicit confirmation for broker DEMO starts and position closure. Never include native DEMO or LIVE in the bulk PAPER action; keep LIVE disabled.
