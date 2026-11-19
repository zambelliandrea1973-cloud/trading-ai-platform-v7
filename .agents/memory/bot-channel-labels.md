---
name: Bot channel labels
description: Consistent user-facing labels for broker DEMO execution and internal PAPER simulation.
---

Use **NATIVO DEMO** (blue, English **NATIVE DEMO**) for BERTO 1 and ANDREA10's broker-execution capability. Use **SIMULAZIONE** (English **SIMULATION**) for every internal PAPER channel, including Five Brains. Dual-channel bots show both labels.

Keep BERTO 10 on its MT4 Expert Advisor and BERTO 1 on its MT5 program/bridge execution path. Make their verified DEMO status and trade results comparably visible in the program, while keeping each bot's rules and PAPER results separate.

**Why:** The user explicitly wants the bots to keep their current terminals while trading and communicating with the program in a similar way.

**How to apply:** Do not move BERTO 1 to MT4 or add a second independent order executor. Reuse the existing MT5 execution path for BERTO 1; connect BERTO 10's MT4 evidence to the program without presenting PAPER trades as broker executions. The user explicitly confirmed “Solo MT4” for BERTO 10 when asked to choose between the existing EA and a separate MT5 engine; this supersedes older plans for a new BERTO 10 MT5 executor.

The user requested: “allinea senza modificare le regole d'ingaggio dei berto”.

**Why:** The alignment concerns communication and reporting, not strategy changes.

**How to apply:** Preserve both bots' entry, exit, sizing, risk and session rules when aligning terminal communication. Do not copy BERTO 10's strategy into BERTO 1.

**Why:** The user requested consistent meanings for the blue labels and questioned why equivalent internal simulations were called virtual, simulation, or shadow.

**How to apply:** Keep channel labels separate from current ON/OFF/waiting state. Do not rename a genuinely observation-only research module to simulation, or change its permissions or behavior just to standardize a badge.
