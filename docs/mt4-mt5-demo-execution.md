# MT4 / MT5 DEMO execution and qualification boundary

## Implementation status

**API-side preparation only — `prepared_not_terminal_verified`.** This
workspace includes the user-provided MQL4 file
`attached_assets/111111111111111BreakoutQQQ_v450_1790858450555`, as well as
independent MT4 and MT5 adapters, account/rate validation, a separately named
DEMO order transport, and a durable DEMO qualification policy/store. The
Windows/VPS terminal service is not present. The MQL4 source has not been
compiled or run on a terminal. No connection to Axi has been tested, no order
has been sent, and the code must not be described as an operational terminal
integration until the remote service and selected Axi account pass the checks
below.

The supplied EA source itself calls MT4 `OrderSend`, `OrderModify`,
`OrderClose`, and `OrderDelete`, and has no broker-account mode guard that
would force those calls to a DEMO account. Do not attach or execute that EA
against any account as part of this backend task; its source is not the
platform's guarded DEMO transport.

The prior MT5 `symbols`/`rates` read protocol is not the new order protocol.
The terminal-side endpoints listed below remain an implementation contract for
the separate Windows/VPS service. A successful mocked adapter test proves
parser and gate behavior only; it does not prove remote terminal behavior.

## Additional terminal bridge wire contract

These endpoints are required for the account-scoped quote and dedicated DEMO
path; neither is supplied by the pre-existing read-only bridge specification.
They must derive identity and prices from the connected terminal, not trust
query/body values as broker evidence.

`GET quote?accountId=<login>&normalizedSymbol=US500&brokerSymbol=<exact
account-mapped-name>` returns:

```json
{
  "accountId": "terminal-login",
  "normalizedSymbol": "US500",
  "brokerSymbol": "exact terminal symbol",
  "terminalType": "MT4",
  "quote": {
    "accountId": "terminal-login",
    "brokerSymbol": "exact terminal symbol",
    "bid": 6500.1,
    "ask": 6500.2,
    "timestamp": "2026-11-24T12:00:00.000Z",
    "provenance": {
      "source": "mt4-terminal",
      "dataType": "executable-quote"
    }
  }
}
```

Use `MT5` and `mt5-terminal` for the independent MT5 adapter. Do not bridge
quotes between accounts or construct quotes from rates.

`GET demo/order-context?accountId=<login>&normalizedSymbol=US500` returns a
fresh terminal identity/account mode, executable quote, exact mapped symbol,
and symbol contract:

```json
{
  "accountId": "terminal-login",
  "terminalType": "MT4",
  "accountEnvironment": "DEMO",
  "identityVerified": true,
  "observedAt": "2026-11-24T12:00:00.000Z",
  "normalizedSymbol": "US500",
  "brokerSymbol": "exact terminal symbol",
  "quote": {
    "accountId": "terminal-login",
    "brokerSymbol": "exact terminal symbol",
    "bid": 6500.1,
    "ask": 6500.2,
    "timestamp": "2026-11-24T12:00:00.000Z",
    "provenance": {
      "source": "mt4-terminal",
      "dataType": "executable-quote"
    }
  },
  "contract": {
    "pointValuePerUnit": 1.0,
    "currency": "USD",
    "marginRequiredPerLot": 100.0,
    "minimumLot": 0.01,
    "lotStep": 0.01,
    "maximumLot": 100.0
  }
}
```

The account read immediately before this context must also report
`externalAccountId`, `terminalType`, `accountEnvironment`, `identityVerified:
true`, `connected: true`, `observedAt`, balance, equity, margin, free margin and
currency. The API additionally checks that the quote/contract are fresh and
that the requested lot size conforms to terminal lot terms.

`POST demo/orders` accepts only the adapter's explicit DEMO payload, including
account/terminal, exact normalized and broker symbols, side/size, expected
price, quote timestamp, short-lived server authorization ID/settings hash,
authorization/expiry timestamps, maximum price deviation, client proposal id,
and mandatory initial stop. The terminal must atomically
verify the active account is DEMO, recheck the current quote/settings/margin,
deduplicate the proposal ID, attach the stop on the server, and reject rather
than open unprotected if it cannot do so. Success must include a filled DEMO
status, same account/terminal/authorization/settings hash, stable order and
position IDs, actual fill price/time/volume, and:

```json
"serverStopLoss": { "confirmed": true, "price": 6487.2 }
```

An absent, unconfirmed, or different stop price is a protocol failure. The
bridge must make the initial stop atomic with the fill: returning an
unprotected fill and promising later repair is not sufficient. Do not provide a
generic or LIVE endpoint.

## Terminal selection and read isolation

- `Mt4BridgeAdapter` and `Mt5BridgeAdapter` are independently selectable. MT4
  has distinct server settings (`MT4_BRIDGE_URL`, `MT4_BRIDGE_API_KEY`,
  `MT4_BRIDGE_ALLOWED_HOSTS`) and its own `mt4-terminal` native-rate and
  executable-quote provenance. MT5 uses the corresponding `MT5_BRIDGE_*`
  settings and `mt5-terminal` provenance.
- Both resolve an exact normalized-symbol mapping from the selected account's
  live terminal inventory. They do not infer suffixes or synthesize bars.
- Both expose `getVerifiedQuote(accountId, symbol)`, which requests the exact
  account's mapped instrument and rejects stale quotes, mismatched terminal or
  account identity, a changed broker symbol, and absent/incorrect terminal
  provenance. Legacy unscoped quote reads remain read-only analytics only; they
  are not admissible as order quotes.
- MT4 rates require the exact matching account, normalized symbol, broker
  symbol, timeframe, and `provenance: { source: "mt4-terminal", dataType:
  "native-rates" }`. MT5 retains its equivalent MT5-native contract.
- New account proof is explicit: `terminalType`, `accountEnvironment`,
  `identityVerified`, `connected`, and fresh `observedAt`, together with the
  terminal account ID. Older account payloads can continue to be read but
  classify as `UNKNOWN` and cannot qualify or authorize an order.
- Account balance/equity/currency/margin/free margin are read from the
  terminal. The order-context contract separately supplies the
  account-scoped symbol point value/currency and per-lot margin requirement;
  the adapter never assumes that one index point equals one unit of account
  currency.

## DEMO order path (not LIVE)

The existing `submitOrder` contract stays read-only and rejects every order.
Only `submitDemoOrder` uses a dedicated `POST demo/orders` transport. It is
closed by default: the server must inject an order authorizer which freshly
checks the strategy's current settings and returns a server-owned
authorization ID, settings hash, maximum entry deviation, and a short
server-side authorization/expiry interval. The authorizer receives the
just-verified quote and contract/lot/margin details. An environment variable
cannot enable it.

Before any DEMO POST, the adapter:

1. Requires the explicit request mode `DEMO`, the expected terminal, and exact
   user/trading-account/connection/account identifiers.
2. Reads the account again and requires a fresh, connected, broker-attested
   `DEMO` identity for that exact login and terminal. `REAL`, `UNKNOWN`, stale,
   old-format, or mismatched account data fails closed.
3. Requests `GET demo/order-context?accountId=...&normalizedSymbol=...` and
   requires a fresh account-bound executable bid/ask quote with exact terminal
   provenance, the exact mapped broker symbol, positive point value, matching
   account/contract currency, broker minimum/step/maximum lot terms, required
   margin, and adequate free margin.
4. Requires a fresh server-side settings authorization, a current executable
   price within the authorized deviation, positive size, and a valid mandatory
   protective stop on the loss side of the entry.
5. Sends only `POST demo/orders`; the legacy/generic order method has no
   fallback. The adapter accepts success only for a broker-confirmed DEMO fill
   with stable order and position IDs and an explicit exact-price
   `serverStopLoss.confirmed: true` acknowledgement. Missing or different stop
   acknowledgement is an error, not a protected-fill claim.

The terminal-side implementation must independently repeat the account,
DEMO-only, symbol, quote, contract/margin, idempotency, and stop checks at the
point of execution. The bridge must atomically reject fills if the initial
server-side stop cannot be attached. A read-only or old bridge has no
`demo/order-context` or `demo/orders` implementation and therefore cannot
execute through these adapters. There is **no generic LIVE transport**, LIVE
authorization method, or automatic LIVE transition.

This repository does not yet have the route/client integration that invokes
the explicit client DEMO selection, injects the strategy settings authorizer,
enforces account ownership, and displays the readiness result. That wiring must
remain server-authorized and must not trust client-supplied review status,
settings hashes, account environment, or quotes.

## DEMO qualification

`getReadiness` is a pure policy function. `DemoReadinessStore` persists evidence
in the existing PostgreSQL `audit_events` table (paper mode and Clerk-user
scoped); no database schema change is needed. If that persistence is degraded,
the policy blocks order authorization rather than treating absent evidence as
success.

The policy needs all of the following before it can report qualified:

- fresh verified DEMO account/terminal identity and connected bridge;
- explicitly passed guide-congruence review and Axi-connection validation;
- at least two distinct actual broker-confirmed DEMO fills, with stable order
  and position IDs and an acknowledged server-side stop;
- broker-history closed-position confirmations matching each counted opening
  order and position; and
- two complete calendar months from the earliest counted fill.

Only terminal order acknowledgements and matching broker-history
confirmations are accepted by the store API; virtual/shadow trades do not count.
Evidence is partitioned by user, trading account, strategy, bridge connection
and broker login. The gate authorizes DEMO only after the reviews/connection checks pass;
the two-month window qualifies the DEMO record. `liveExecutionEnabled` is
permanently `false`, including when qualification is complete.

The route/UI integration can consume `getReadiness(...)` for the pure policy or
`demoReadinessStore.getTrialSummary(...)` for the stored trial counts, matched
close confirmations, stable evidence IDs, and qualification dates. A degraded
evidence store is returned as blocked rather than an empty successful trial.

The current adapter receipt can supply fill IDs and terminal stop
acknowledgement, but no existing route/service currently calls the store or
loads durable, reviewed guide/connection approvals. The owning agent must wire
that integration before readiness is exposed to a UI or used for an order.

## MQL4 source review note

The supplied file is source evidence, not proof that the EA compiles, that an
Axi bridge is running, or that MT5 behaves equivalently. It resolves the
document's suffix-neighbor ambiguity: `BuildLevels` uses circular suffix
distance `< 10`, retaining the lower suffix on LONG days and the higher on
SHORT days (`BreakoutQQQ_v450.mq4`, lines 411–420).

It also reveals rules/differences that should be decided against the guide
before any strategy-engine work:

- The code supports `RiskPercent=0` with fixed `Lots`, `TrailDistPts=0` with
  TP30 at `level +/- 30` (22 points beyond the `level +/- 8` breakout trigger),
  and `MaxPrevRangePct=0` / `MaxDistPts=0` as disabled filters (inputs lines
  63–75 and `OpenTrade`, lines 490–497). These options were reported missing
  from the platform DEMO engine; the source now demonstrates their intended EA
  behavior but does not implement them in the platform.
- The EA calculates point value from `MODE_TICKVALUE / MODE_TICKSIZE`, risk
  from current `AccountBalance()`, includes current spread in risk-per-lot,
  checks free margin with `AccountFreeMarginCheck`, and caps lots by configured
  and broker maxima (`TradeLots` / `OpenTrade`, lines 435–475 and 490–505).
  Platform DEMO sizing is still not equivalent merely because the EA source
  has these calculations.
- The EA retries after an initial send with no stop/take-profit if the
  broker rejects attached stops; if a later `OrderModify` fails, it only logs
  and alerts while the open position can remain without a server stop
  (`OpenTrade`, lines 505–519). That is not a safe basis for the stricter
  broker-confirmed protective-stop gate here.
- Trailing uses closed M1 bars and at most three retries in a candle, not a
  formally verified wall-clock three-per-minute limiter (`ManageTrailing`,
  lines 531–588). Its `iBarShift`/extreme window starts at shift 1 and may
  include the full entry candle, including prices from before the actual fill.
- `TrailMinStepPts` is fixed at 0.2 in the source (line 80), a trailing
  improvement threshold not stated in the guide. During live ticks,
  `CheckTouch(0)` can register a touch and the same `OnTick` loop can observe
  the breakout trigger, so this source does not impose the platform replay's
  wait for a later M1 candle. The first-touch arrival direction is deliberately
  classified from the preceding M1 close (`CheckTouch`, lines 628–648); that
  approach is explicit in the source. A tick-accurate source/runtime replay is
  needed to decide the entry-timing difference.
- The initial stop is calculated from the theoretical breakout price
  `level +/- 8`, not the actual fill (`OpenTrade`, lines 494–497); slippage may
  make the realized stop distance differ from the nominal 13 points. The EA
  also has a separate `SlippagePoints=30` in broker-point units (line 90),
  which is not automatically the same as its two-price-point chase limit.
- It may submit more than one triggered level in the same tick, and its
  per-level deduplication does not establish a shared account-wide risk budget
  or prove a single active EA instance (`OnTick`, lines 797–812;
  `HasTradeForLevelToday`, lines 479–487).
- The code stores static holiday/half-day lists as user inputs, retries QQQ
  downloads every 15 minutes (60 minutes for Alpha Vantage), retries a missing
  previous-session M1 range every ten minutes, waits 90 seconds after a
  detected outage, and attempts forced exit on ticks outside the session
  (`US_Holidays`/`US_HalfDays`, lines 74–75; `CheckDownload`, 386–405;
  `OnTimer`, 728–745; `OnTick`, 756–812). These are source-level behaviors,
  not proof of a durable service lifecycle or of successful close/stop
  reconciliation.
- The range gate is strict `< MaxPrevRangePct`, so exactly 1.3% is blocked
  (`CalcPrevRange`, lines 694–699). The guide's wording says no trade when the
  range *exceeds* 1.3%. On 2026-10-01 the user explicitly chose the original
  source boundary: the platform blocks at or above the configured threshold.
- The EA's previous-session range allows up to 30 missing M1 observations via
  `n >= (en-st)-30` (`CalcPrevRange`, lines 674–695), whereas the platform's
  audited implementation rejects a partial session. This is another potential
  difference, not a recommended relaxation.
- Holiday and half-day calendars are user-supplied static date lists (sample
  dates through 2027 in this copy), not a maintained NYSE calendar. An expired
  list can make a trading-day decision wrong; it must not be treated as current
  calendar verification.

No strategy-engine or source-EA order behavior, data-source permission, or LIVE
capability was changed in response to this source review. The source does not establish
Yahoo/Stooq/Alpha Vantage authorization, terminal compatibility, compilation,
performance, or MT5 equivalence.

## Not implemented / terminal verification blockers

The new transport validates one entry and its initial server stop. It does not
yet implement a complete unattended trade lifecycle. Do not claim these
operational requirements are met:

- real terminal/bridge reconnect scheduling with the required 90-second
  backoff;
- recovery that reconstructs state without chasing an offline price, closes
  overdue positions, and reconciles authoritative positions/orders/history;
- server-side stop restoration/trailing amendments with no more than three
  retries per minute;
- forced session-end liquidation and confirmation/reconciliation of every
  position and pending order;
- idempotent bridge-side handling across a timeout where the result of a
  submitted order is unknown; or
- actual compilation/deployment and Axi-account validation of either bridge.

Do not add blind order retries to compensate. The terminal service must support
stable client proposal idempotency and expose authoritative order, position,
close, and stop state before these controls can be implemented safely.

## Required external verification checklist

1. Implement and secure the selected terminal's read endpoints, plus the
   DEMO-only order-context and order endpoints if execution is separately
   approved for testing. Use HTTPS, narrowly scoped host/IP allowlists, and
   constant-time bridge-key checks.
2. On the actual selected Axi account, verify terminal type, account login,
   `DEMO` mode, connection state, timestamp freshness, account currency,
   margin/free margin and symbol-specific point value/margin.
3. Compare exact account-scoped native MT4/MT5 candles and executable quotes
   with the terminal chart/ticks. Verify symbol changes and account switches
   fail closed.
4. Pass guide-congruence review and Axi connection validation using a durable,
   operator-reviewed source; do not set them from environment variables.
5. If a DEMO execution test is approved, use a dedicated Axi DEMO account only.
   Verify the remote terminal rejects REAL/UNKNOWN identity, stale quotes,
   inadequate margin, invalid settings, duplicate proposal IDs, and unprotected
   orders. Confirm server-side SL acknowledgement and broker history/position
   closure against the terminal.
6. Complete reconnect, offline/no-chase, max-three-per-minute stop retry,
   forced-exit, and reconciliation controls before making an unattended
   execution claim.

Until all applicable checks are independently completed, keep this path
labelled `prepared_not_terminal_verified`; maintain PAPER/read-only defaults
and never use LIVE.