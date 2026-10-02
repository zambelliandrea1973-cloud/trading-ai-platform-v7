# Five Brains verified DEMO feeds

The manual `/api/decision/evaluate` and `/api/strategy-demo/five-brains/evaluate`
routes accept user-supplied evaluations and do not attest to an external source.
`POST /api/decision/verified/evaluate` collects a server-side snapshot. The
authenticated route requires the `FIVE_BRAINS_STRATEGY` DEMO entitlement. This
path never calls a broker order endpoint; LIVE execution remains disabled.

## Public source adapters

The default macro provider is the official Federal Reserve calendar JSON:

- `federal-reserve-public` — `https://www.federalreserve.gov/json/calendar.json`
  (the JSON data endpoint used by the Federal Reserve's public calendar page).
  The adapter reads the publisher's HTTP `Last-Modified` timestamp and accepts
  only explicit month, day, and timed events. Event times are converted from
  `America/New_York` with the IANA timezone database. Untimed and invalid dates
  are omitted. The calendar does not publish an economic-impact classification;
  the adapter does **not** invent one.
- `bls-public` — `https://www.bls.gov/schedule/news_release/bls.ics`
  (Bureau of Labor Statistics iCalendar feed). This is an optional alternative
  selected with `FIVE_BRAINS_MACRO_PROVIDER=bls-public`. Event timestamps use
  the feed's explicit `TZID=US-Eastern` values. The response must include a
  valid HTTP `Last-Modified` header; without that publisher timestamp, this
  provider fails closed instead of treating fetch time as source freshness.
  BLS does not provide event-impact labels, so none are synthesized.

The Federal Reserve JSON feed's publisher `Last-Modified` timestamp is retained
as the observation time; fetch time is not substituted. Macro freshness remains
24 hours. These calendars are scheduled publisher events, not market prices,
forecasts, event-impact ratings, or a complete global economic-release calendar.
A source that does not meet freshness or parsing requirements remains `STALE`,
`INVALID`, or `UNAVAILABLE`; no source cadence silently relaxes the freshness
gate.

The default issuer fundamentals source is the official, free SEC EDGAR XBRL
Company Facts service:

- `sec-edgar-public` — `https://data.sec.gov/api/xbrl/companyfacts/`
  (SEC Company Facts). The safe built-in ticker-to-CIK map is limited to AAPL
  (`0000320193`) and MSFT (`0000789019`). A deployment can add exact ticker/CIK
  string mappings with `FIVE_BRAINS_SEC_ISSUER_MAP`. Every lookup first fetches
  the mapped issuer's official
  SEC submissions record and requires an exact ticker and CIK match; the
  Company Facts CIK and legal entity name must then match that verified
  submission. A mapping is never treated as proof by itself. Unknown tickers
  remain `UNAVAILABLE`; the blocked SEC global ticker index is not needed.
- Only filed US-GAAP revenue and operating-income facts are used. Trailing
  revenue growth and operating margin are derived from aligned annual and
  year-to-date filing periods where the necessary comparative periods exist.
  Source period end, filing date, SEC acceptance timestamp, the Company Facts
  citation, and the submissions identity citation are preserved in the evidence.
  Forward EPS, TTM EPS, P/E, sector medians, ROE, and debt/equity are not
  synthesized from this source and remain absent.
- SEC filings are published quarterly/annually rather than daily; the SEC
  fundamentals observation is accepted for up to 120 days from its publisher
  acceptance timestamp. Older filings are `STALE`. Gateway fundamentals retain
  the existing 7-day freshness policy.

There is no compatible company-fundamentals source for the requested `QQQ` ETF
or `US500`/`SPX500` index/CFD instrument. Company EPS, revenue, margin, and
sector valuation fields do not describe an ETF or an index. Such symbols are
explicitly left `UNAVAILABLE` for the fundamentals input, even if a
company-shaped payload is supplied by a gateway. No company EPS, index P/E,
constituent aggregate, or valuation score is inferred. In particular,
previously observed Invesco metrics with an effective date of August 31 must not
be represented as current on October 1.

## Optional deployment-authorized JSON providers

A deployment may explicitly select `gateway` for an authorized provider:

- `FIVE_BRAINS_MACRO_PROVIDER=gateway`
- `FIVE_BRAINS_MACRO_FEED_URL=https://<trusted-provider-host>/<calendar-path>`
- `FIVE_BRAINS_FUNDAMENTALS_PROVIDER=gateway`
- `FIVE_BRAINS_FUNDAMENTALS_FEED_URL=https://<trusted-provider-host>/<facts-path>`
- Optional server-side `FIVE_BRAINS_MACRO_AUTHORIZATION` and
  `FIVE_BRAINS_FUNDAMENTALS_AUTHORIZATION` values are sent only as the HTTP
  `Authorization` header. Populate these using the deployment's existing
  server-side environment/secrets integration; do not put credentials in URLs,
  responses, source citations, or logs.

Gateway responses are JSON objects scoped to the exact requested symbol, with
an actual upstream observation timestamp and a source citation on the configured
host. Macro events have the shape
`{ "at": "<source timestamp>", "title": "<source title>", "impact": "HIGH" }`;
`impact` is optional and must be explicitly supplied by the selected provider.
Fundamental responses may provide only metrics genuinely appropriate to the
requested instrument and their stated observation time. A deployment gateway
does not override the ETF/index incompatibility above. Provider values remain
subject to validation and the 7-day gateway fundamentals freshness limit.

Provider selection is explicit and HTTPS-only. Public sources need no
credentials; gateway credentials, if configured, are sent only in the
authorization header. Requests are limited to a configured/fixed host,
redirect-denied, time-limited to five seconds, and bounded to 100 KB for
gateway bodies (1 MB for public calendar bodies). Secret-looking URL query keys
and URL credentials are rejected. No unset provider silently falls back to a
different paid source.

`getFiveBrainsFeedReadiness(symbol?)` exposes structured, secret-free selection
and last-observation status for macro, fundamentals, publisher news, native M1,
statistical derivation, and account context. Request-scoped providers are
reported as request-scoped, not as live-verified. Its `complete` field is
intentionally always `false`; readiness must be established by each collected
snapshot rather than inferred from configuration alone. The operations UI shows
the macro source as `NOT_CHECKED`/`WAIT` until a verified-feed evaluation has
actually fetched it; configuration alone is not presented as live health.

## Request-scoped checks and gate

Request example:

```json
{ "accountId": "<connected MT5 account>", "symbol": "QQQ", "comparisonSymbol": "SPY", "horizon": "intraday" }
```

The connected account ID must match the bridge account. The bridge must supply
native M1 rates, a fresh bid/ask quote, account balance/equity/margin, positions,
closed history, and a connected status. The technical input needs the most
recent 30 continuous native M1 closes. The statistical correlation uses only
aligned, continuous native-M1 returns and requires at least 20 observations.
No demo prices or non-broker candle source is substituted.

RSS headlines remain on the publisher source-verification pipeline. A headline
must cite an HTTPS publisher URL, be fresh within six hours, and explicitly
name `QQQ` or `SPY` to count for that ETF. A broad Nasdaq or S&P 500 headline is
not ticker-specific evidence.

Technical and statistical native-M1 evidence must be fresh within 15 minutes;
quotes within one minute; macro within 24 hours; SEC fundamentals within 120
days (gateway fundamentals within seven days); and cited RSS within six hours.
All six evidence categories must be `OK` before an indicative virtual entry can
be recorded. Missing, stale, malformed, or symbol-mismatched data remains
`WAIT`; no score or metric is fabricated.
Broker ask is used for an indicative BUY and bid for SELL; this is **not** a
broker fill.

`GET /api/decision/verified/evaluations` returns the last 100 saved evaluations
and indicative performance from the latest saved mark per proposal.
`POST /api/decision/verified/evaluations/:id/mark` saves a later fresh broker
quote (bid for a virtual BUY exit, ask for a SELL exit). Percentage returns
are unrealized and exclude fees/slippage; no account P&L or broker order is
created. A missing fresh quote returns a wait status and no result is invented.