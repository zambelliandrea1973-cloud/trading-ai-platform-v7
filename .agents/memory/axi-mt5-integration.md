---
name: Axi MT5 integration boundary
description: Safety and architecture rules for the future Axi Select and MetaTrader 5 connection.
---

Treat Axi Select compatibility as a MetaTrader 5 bridge integration, not a direct dependency of the analysis engine. Exchange normalized account, quote, position, history, and order data through a broker adapter while keeping the current operating mode PAPER.

**Why:** The trading terminal normally operates in a separate Windows/VPS environment, and coupling it to the web app would expose execution and broker-specific failure modes too early.

**How to apply:** Keep credentials and the terminal bridge outside the frontend and database schemas. Start with read-only health, market, account, and position synchronization; require an explicit, independently reviewed transition before any LIVE order capability can be enabled. Preserve audit events for every connection-state or execution-mode change.

Bridge security history is a PostgreSQL audit trail. If that persistence layer is unavailable, surface an explicit degraded state and continue retrying writes, but never infer that the bridge can execute LIVE.

**Why:** Operational auditability must survive process restarts, while a database outage must not weaken the PAPER-only execution boundary.

**How to apply:** Read recent bridge events from durable storage for operator views; record authenticated heartbeats, health failures, and rejected key or allowlist checks. Keep the broker mode PAPER and `executionEnabled` false regardless of audit-store health.

For the initial comparison of Berto and Five Brains, DEMO means simulations inside the app using verified MT5 market data, not orders sent to an MT5 demo account. If native US500 M1 history is unavailable, Berto waits; do not synthesize M1 candles from spot quotes or count unverified fills as performance.

**Why:** The user chose in-app simulation to compare the two strategies before deciding whether either should ever trade automatically. Spot quotes cannot establish the historical candle sequence or execution costs required for a credible comparison.

**How to apply:** Keep strategy permissions independent per account and strategy, mark missing feed or execution evidence explicitly, and require a separately approved LIVE transition after a meaningful DEMO track record.

The MT5 heartbeat is machine-to-machine traffic: it may bypass the user session only when its dedicated bridge key and source-IP allowlist both pass. Every broker read remains behind the user session, with additional read-key/IP controls where defined.

**Why:** A Windows/VPS bridge cannot carry a browser Clerk session, but widening the bypass to broker reads would expose account and market data.

**How to apply:** Keep the heartbeat as the sole pre-session broker endpoint. Mount status, quotes, account, positions, and history after user authentication; test the production route order, not only isolated routers.

SCALP, INTRADAY, and SWING may have independent OFF/DEMO selections, but they share one account-wide risk budget and one per-symbol ownership lock. LIVE cannot be enabled through configuration alone.

**Why:** Independent time horizons must not multiply exposure or open competing positions on the same instrument, and an environment toggle is too weak for real-order authorization.

**How to apply:** Enforce risk and symbol ownership above individual modes. Reject every LIVE transition and LIVE lock until a separately reviewed code authorization exists; release symbol ownership only after an authoritative close confirmation.

For Berto performance measurement, a native candle's timestamp is its opening time, not proof of the touch's exact time. Keep setup confirmation and trailing updates on closed native M1 boundaries, while sourcing actual entry and exit prices from chronological executable bid/ask history.

**Why:** OHLC data does not reveal intraminute event order. Treating a candle opening as the touch instant, or updating a closed-M1 trailing rule on each quote, can manufacture early fills and change the strategy being measured.

**How to apply:** Require fills in a later candle than the touch candle, reject lookahead and incomplete timelines, and never substitute a theoretical stop price for an evidenced executable exit. Monetary P&L also requires a verified contract point value; a US500 price point must not be assumed to equal one USD per lot.