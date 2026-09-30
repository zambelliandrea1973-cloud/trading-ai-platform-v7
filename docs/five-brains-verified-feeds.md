# Five Brains verified DEMO feeds

The existing manual `/api/decision/evaluate` and `/api/strategy-demo/five-brains/evaluate`
routes are **user-supplied evaluations**. They do not attest to an external source.
Use `POST /api/decision/verified/evaluate` for a server-collected snapshot.
All endpoints require authentication and the `FIVE_BRAINS_STRATEGY` DEMO entitlement.
LIVE execution is disabled; this path never calls the broker order endpoint.

Request: `{ "accountId": "<connected MT5 account>", "symbol": "QQQ", "comparisonSymbol": "SPY", "horizon": "intraday" }`.
The connected account ID must match the bridge account. The bridge must supply native
M1 rates for both symbols, a fresh bid/ask quote, account balance/equity/margin,
positions, closed history and a connected status. Missing data results in `WAIT`,
with per-input `health`, `source`, `checkedAt` and `observedAt` in the response.
The technical signal uses the most recent 30 continuous M1 closes; the statistical
signal uses at least 20 aligned M1 returns from the comparison instrument.
Neither data path substitutes demo prices.

Set both **server-side** environment variables to HTTPS JSON feed endpoints:

- `FIVE_BRAINS_MACRO_FEED_URL`: returns `{ "symbol": "QQQ", "observedAt": "2026-09-29T12:00:00Z", "sourceUrl": "https://provider.example/calendar/qqq", "events": [{ "at": "2026-09-29T14:00:00Z", "impact": "HIGH" }] }`
- `FIVE_BRAINS_FUNDAMENTALS_FEED_URL`: returns `{ "symbol": "QQQ", "observedAt": "2026-09-29T12:00:00Z", "sourceUrl": "https://provider.example/fundamentals/qqq", "metrics": { "epsTtm": 5, "revenueGrowthPct": 10, "operatingMarginPct": 25 } }`

The service adds `?symbol=...` to each URL. Use a trusted provider that can
return instrument-specific timestamps, citations and financial values. The
citation must be HTTPS and on the configured feed host. The server rejects
redirects and stale, malformed or mismatched responses. Do not put API tokens
in URLs; an authenticated gateway can be configured behind these endpoints.
RSS headlines come from the existing BBC/CNBC source verification pipeline;
no curated/mock news is accepted on this route. For QQQ or SPY, the publisher
headline must explicitly name the ETF ticker; a general Nasdaq/S&P 500
headline is not sufficient evidence for the specific instrument.

The two configured feeds refresh every minute for active symbols. Broker reads
are request-scoped rather than stored in the public feed cache. An unset or
unavailable source remains `UNAVAILABLE`: it is never replaced with fabricated
signals or a manual score. All six evidence categories must be `OK` before an
indicative virtual entry can be recorded. The broker's ask is used for an
indicative BUY and bid for SELL; this is **not** a broker fill.

`GET /api/decision/verified/evaluations` returns the last 100 saved evaluations
and indicative performance from the latest saved mark per proposal.
`POST /api/decision/verified/evaluations/:id/mark` saves a later fresh broker
quote (bid for a virtual BUY exit, ask for a SELL exit). Percentage returns
are unrealized and exclude fees/slippage; no account P&L or broker order is
created. A missing fresh quote returns a wait status and no result is invented.