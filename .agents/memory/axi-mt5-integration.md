---
name: Axi MT5 integration boundary
description: Safety and architecture rules for the future Axi Select and MetaTrader 5 connection.
---

Treat Axi Select compatibility as a MetaTrader 5 bridge integration, not a direct dependency of the analysis engine. Exchange normalized account, quote, position, history, and order data through a broker adapter while keeping the current operating mode PAPER.

Run an external Windows-side bridge on a local Windows PC or a full Windows VPS, not on the built-in MetaTrader/MQL5 virtual-hosting service.

**Why:** MetaTrader virtual hosting migrates charts, indicators and Expert Advisors rather than providing a general Windows environment for the bridge. Its official migration documentation also says automated trading is always permitted on the virtual platform regardless of the local toggle; migration can therefore undermine a user's expectation of read-only testing.

**How to apply:** Do not recommend buying the in-terminal hosting offer to solve bridge connectivity or migrate an EA during read-only qualification. A local PC is sufficient for initial checks if it remains awake, online and running MT5. If uninterrupted hosting is later needed, select an environment that actually supports the separate bridge service. Reference: https://www.metatrader5.com/en/terminal/help/virtual_hosting/virtual_hosting_migration

**Why:** The trading terminal normally operates in a separate Windows/VPS environment, and coupling it to the web app would expose execution and broker-specific failure modes too early.

**How to apply:** Keep credentials and the terminal bridge outside the frontend and database schemas. Start with read-only health, market, account, and position synchronization; require an explicit, independently reviewed transition before any LIVE order capability can be enabled. Preserve audit events for every connection-state or execution-mode change.

Bridge security history is a PostgreSQL audit trail. If that persistence layer is unavailable, surface an explicit degraded state and continue retrying writes, but never infer that the bridge can execute LIVE.

**Why:** Operational auditability must survive process restarts, while a database outage must not weaken the PAPER-only execution boundary.

**How to apply:** Read recent bridge events from durable storage for operator views; record authenticated heartbeats, health failures, and rejected key or allowlist checks. Keep the broker mode PAPER and `executionEnabled` false regardless of audit-store health.

Keep in-app DEMO simulation separate from broker DEMO operation. If native US500 M1 history is unavailable, Berto waits; do not synthesize M1 candles from spot quotes or count virtual/unverified fills as operational evidence.

**Why:** An in-app simulation and an actual order on a demo account prove different things. Spot quotes cannot establish the historical candle sequence or execution costs required for a credible comparison.

**How to apply:** Keep strategy permissions independent per account and strategy, mark missing feed or execution evidence explicitly, and follow the current project validation requirements in replit.md rather than assuming DEMO authorizes broker orders.

The user wants BERTO's trial orders on the Axi DEMO account, with reports also in the platform, not just internal virtual buys.

**Why:** The user selected “Sul conto Axi DEMO” and added “ma con report anche sulla mia piattaforma”.

**How to apply:** Prepare DEMO order capability and broker-confirmed reporting together, keeping initial submission disabled until the existing safety checks pass. Do not present internal virtual results as this requested trial.

The connection must retain its configuration across PC shutdowns and reconnect after restart. Do not use a temporary Cloudflare tunnel that requires replacing the address each time.

**Why:** The user explicitly rejected repeating the connection setup after switching the PC off.

**How to apply:** Prefer a persistent configuration and automatic reconnect. Explain that stable configuration does not make an offline PC available, and do not claim a proposed outbound transport has already been implemented.

The stable bridge must support changing networks, providers and public IP addresses without requiring reconfiguration.

**Why:** The user explicitly raised using different connections at home and work.

**How to apply:** Design the new outbound transport around authenticated device identity rather than a fixed residential IP. Do not weaken the existing inbound heartbeat IP allowlist to retrofit this requirement.

The legacy MT5 heartbeat may bypass the user session only when its dedicated bridge key and source-IP allowlist both pass. A stable outbound transport has separate, pairing-derived device authentication for enrollment and read-command polling/results; it does not bypass authentication on user-facing broker reads.

**Why:** A Windows/VPS bridge cannot carry a browser Clerk session. Changing networks rules out a residential-IP identity for outbound clients, but widening a bypass to unauthenticated broker reads would expose account and market data.

**How to apply:** Leave the legacy heartbeat's IP checks intact. Only the dedicated authenticated device transport runs before the browser-session guard. Mount pairing-code creation, owner status and ordinary broker reads after user authentication; test route order, not only isolated routers.

Use durable request/result storage for the outbound bridge rather than assuming a persistent socket or a single server process.

**Why:** The platform's hosting can replace or scale API workers while the Windows client is connected; process-local queues would lose the association between a requested read and its result.

**How to apply:** Enrollment and read results must survive process replacement. Reconnect must retain the device identity, enforce command expiry and reject result replay. This does not authorize broker orders.

SCALP, INTRADAY, and SWING may have independent OFF/DEMO selections, but they share one account-wide risk budget and one per-symbol ownership lock. LIVE cannot be enabled through configuration alone.

**Why:** Independent time horizons must not multiply exposure or open competing positions on the same instrument, and an environment toggle is too weak for real-order authorization.

**How to apply:** Enforce risk and symbol ownership above individual modes. Reject every LIVE transition and LIVE lock until a separately reviewed code authorization exists; release symbol ownership only after an authoritative close confirmation.

For Berto performance measurement, a native candle's timestamp is its opening time, not proof of the touch's exact time. Keep setup confirmation and trailing updates on closed native M1 boundaries, while sourcing actual entry and exit prices from chronological executable bid/ask history.

**Why:** OHLC data does not reveal intraminute event order. Treating a candle opening as the touch instant, or updating a closed-M1 trailing rule on each quote, can manufacture early fills and change the strategy being measured.

**How to apply:** A same-minute fill needs ordered executable evidence establishing touch before breakout; OHLC alone cannot establish this. Reject lookahead and incomplete timelines, and never substitute a theoretical stop price for an evidenced executable exit. Monetary P&L also requires a verified contract point value; a US500 price point must not be assumed to equal one USD per lot.