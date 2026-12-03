# Common bot operations

The registry in `bot-registry.ts` is the operational source of truth for current
and future bots. A bot has one terminal assignment, independent DEMO and PAPER
channels, and an explicit native capability. It does not imply an installed EA,
a working connection, or permission to trade.

## Assignments

- BERTO 1–8: MT5 data; native engines are integrated only for BERTO 1–3.
- BERTO 10 and 11: MT4, for both native EA reporting and internal simulation.
- ANDREA9, ANDREA10 and Five Brains: MT5. Only ANDREA10 has a native DEMO engine
  among these three. ANDREA9 is not an invented BERTO9.
- BERTO10 native attribution: Magic 260947 and RS/RR comments.
- BERTO11 native attribution: Magic 260948 and RS/RR comments.

## Read and write paths

`GET /api/bot-operations` reads only owner-filtered stored state. It never
enrolls, activates, checks a terminal or changes a master PC. It distinguishes
authorization, strategy phase, original evidence clocks and source alignment.

`POST /api/bot-operations/:botId/:channel` is the common command entry point.
It validates capabilities, owner identity, entitlement, channel and explicit
DEMO start consent before calling the existing strategy service. LIVE is absent.
Its receipt is not proof of execution or healthy data. The UI refreshes the
owner's reports after commands, including uncertain failures, without retrying.

Specialized configuration/verification and existing compatibility endpoints
retain their original validation and safety rules. Common controls do not grant
additional permissions or weaken those rules.

The same `BotOperationsPanel` renders DEMO and PAPER. It never treats a fresh
dashboard fetch, an enabled flag or a scheduler attempt as a fresh Axi quote.
Protective pause/close remain requestable from owner-scoped cached capabilities
when refresh fails; starts do not.

## Preserve engine-specific protections

The common operation names do not erase existing protection behavior. In
particular, BERTO native pause requests broker-confirmed cancellation/closure;
PAPER and ANDREA10 pause stop new entries while managing existing exposure.
The contract exposes `pauseBehavior`, and native pause requires a confirmation
that describes the consequence. Do not silently change this as a UI refactor.

MT4 native channels are external, read-only integrations. They have verification,
not invented remote start/stop. A missing MT4 DEMO mapping or missing Windows
transport remains an explicit blocker, not a zero-trade successful connection.
No installer, pairing, PC master or production deployment is changed by this work.

## BERTO10 source cutover

Old MT5-backed PAPER positions remain managed using their original source with
new entries prohibited. A flat old book cannot resume new MT5 entries.
Cutover occurs only on an explicit per-bot start after pause and verified MT4
mapping/account/currency. Existing MT4 account bindings cannot be silently moved.

The transaction locks the owner/book, preserves initial capital, cash,
drawdown, consumed setups, daily stops and rotation counters, records the source
boundary and archives prior source/book evidence. It fences old workers by
clearing their lease and sets activation time to the cutover, preventing replay.
Historical trade rows are not modified or labeled with the new terminal.
Legacy trades without recorded provenance remain `LEGACY_UNVERIFIED`.

The two MT4 simulations share one owner/account/contract-scoped market acquisition
per scheduler batch. Each receives an independent copy with original quote/account
clocks, revalidated before strategy processing and transaction commit.

## Adding a bot

1. Supply approved strategy directives and an explicit terminal assignment.
2. Register stable channel identities and implemented capabilities; do not
   advertise native execution before its adapter exists.
3. Implement the strategy adapter/engine and its channel-specific persistence and
   reconciliation. A registry entry alone must fail closed, not use another
   strategy as fallback.
4. Add contract, dispatch, source-isolation and clock-boundary tests. Reuse the
   common operations UI instead of creating another activation workflow.
5. Keep broker orders, capital, evidence and results separate from PAPER.
