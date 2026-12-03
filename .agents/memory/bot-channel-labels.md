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

The user wants the DEMO Axi page to organize PC master selection, connection verification, and controls for all bots that execute directly on Axi DEMO. Simple internal simulations using Axi data belong outside this command page.

**Why:** The user explicitly requested this separation to make the trading controls understandable.

**How to apply:** Keep broker DEMO commands together and separate from Laboratory PAPER activation. Do not imply that choosing an MT5 master also configures MT4 or proves fresh Axi prices.

“Anche i bot in demo axi hanno comunque una copia in simulazione interna ... su dati ricevuti da axi.”

**Why:** The user explicitly asked to remember that native DEMO bots also have an internal simulation counterpart.

**How to apply:** Preserve each DEMO bot's separate internal simulation when organizing native broker controls. Separate activation and results by channel; an Axi data source does not turn an internal simulated trade into a broker DEMO execution.

MT4 and MT5 commands and checks belong together on the same DEMO Axi page.

**Why:** The user explicitly asked to have both terminals' controls on one page.

**How to apply:** Separate the two verified data sources within that page, not into separate command pages. Do not imply that a shared UI supplies a missing MT4 bridge or remote EA activation capability.

“Anche Berto 11 gira su mt4.” BERTO 11 is not solely an internal PAPER bot; it also has a native MT4 EA.

**Why:** The user corrected the earlier description that treated BERTO 11 as PAPER-only.

**How to apply:** Include BERTO 11 alongside BERTO 10 under MT4 native DEMO controls, while preserving its separate internal simulation. The stated terminal does not prove installed/connected status or authorize execution. Never substitute BERTO 10 attribution or PAPER results for BERTO 11 native evidence.

The new paired Windows MT4 bridge is read-only for account data and PAPER simulations. It must remain separate from BERTO 10's existing native MT4 DEMO execution path.

**Why:** The user reiterated that BERTO 10 should work on MT4 while requesting the new bridge for read-only data and internal simulation.

**How to apply:** Selecting or linking the read-only bridge may provide data for reports and PAPER, but must not enable, disable, or replace the existing MT4 EA execution path.
