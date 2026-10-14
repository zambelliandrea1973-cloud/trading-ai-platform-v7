# Five Brains verified DEMO feeds

The manual `/api/decision/evaluate` and `/api/strategy-demo/five-brains/evaluate`
routes accept user-supplied evaluations and do not attest to an external source.
`POST /api/decision/verified/evaluate` collects a server-side snapshot. The
authenticated route requires the `FIVE_BRAINS_STRATEGY` DEMO entitlement. This
path never calls a broker order endpoint; LIVE execution remains disabled.

## Public source adapters

The default macro provider (`official-us-public`) combines four required US
categories: Fed, CPI, Employment Situation and national quarterly GDP. It does
not claim a complete global macro calendar. `fiveBrainsPublicSources` aggregates
independently checked official sources; a failed source never removes the
successfully parsed events from other sources or becomes a fabricated event.

- `federal-reserve-public` — `https://www.federalreserve.gov/json/calendar.json`
  (the JSON data endpoint used by the Federal Reserve's public calendar page).
  The adapter reads the publisher's HTTP `Last-Modified` timestamp and accepts
  only explicit month, day, and timed events. Event times are converted from
  `America/New_York` with the IANA timezone database. Untimed and invalid dates
  are omitted. The calendar does not publish an economic-impact classification;
  the adapter does **not** invent one. Selecting this legacy Fed-only provider
  explicitly leaves CPI, employment and GDP coverage missing, so verified
  collection stays WAIT.
- `bls-public` — `https://www.bls.gov/schedule/news_release/bls.ics`
  (Bureau of Labor Statistics iCalendar feed). This is an optional alternative
  selected with `FIVE_BRAINS_MACRO_PROVIDER=bls-public`. Event timestamps use
  the feed's explicit `TZID=US-Eastern` values. The response must include a
  valid HTTP `Last-Modified` header; without that publisher timestamp, this
  provider fails closed instead of treating fetch time as source freshness.
  BLS does not provide event-impact labels, so none are synthesized.
- When the BLS ICS is unreachable or lacks upcoming events for a requested
  category, the aggregator attempts only these fixed official BLS HTML tables:
  `https://www.bls.gov/schedule/news_release/cpi.htm` and
  `https://www.bls.gov/schedule/news_release/empsit.htm`.
  Only explicit release-date/time cells are used, not the reference-month
  column. BLS release schedules use Eastern Time (`America/New_York`).
  The official monthly calendar confirms “All times on calendar are Eastern
  Time”: `https://www.bls.gov/schedule/2026/10_sched.htm`.
   In strict publisher-timestamp mode, valid non-future HTTP `Last-Modified`
   is mandatory for these alternatives too. Search results and cached research pages
  are not runtime evidence. `bls-public` selects BLS only and therefore leaves
  Fed and GDP missing.
- BEA official subscription —
  `https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics`,
  linked by `https://www.bea.gov/news/schedule`.
  National GDP advance, second and third estimates are selected from their
  explicit titles; county/state-only GDP and unrelated releases are not
  substitutes. BEA publishes explicit UTC timestamps, including the correct
  seasonal 12:30/13:30 UTC times for 08:30 Eastern. Folded ICS lines are
  unfolded. The HTTP `Last-Modified`, not the event start or the retrieval
  time, establishes publisher freshness.

Coverage records retain category, health, citation, publisher `observedAt`,
retrieval `checkedAt`, validation basis, event count and next release timestamp.
On October 6, 2026 the owner authorized `OFFICIAL_SCHEDULE_RECHECK`: all four
categories require a runtime document check less than one minute old, explicit
dates/times/timezone/citations, and an upcoming release within 120 days.
The application collector explicitly uses this policy; standalone adapters
retain strict publisher-timestamp defaults unless passed the approved policy.
The aggregate observation is still the oldest actual available publisher time,
never retrieval time. Publisher updates may remain old or unknown/null.
Missing or expired schedule checks produce `DEGRADED`/partial
coverage and WAIT; total unavailability remains `UNAVAILABLE`. Readiness details
surface these checks in the existing Five Brains operational panel, and saved
verified evaluations retain the structured coverage in macro evidence.

Eastern wall times are round-tripped against the IANA timezone database.
Invalid dates, spring-forward gaps, repeated fall-back hours without an offset,
all-day events and unknown timezone identifiers are rejected rather than guessed.

### Direct verification, October 5, 2026

- BLS ICS, both category-specific HTML tables, the annual schedule and the
  CPI/Employment Situation `.txt` releases returned HTTP **403** from the
  application environment. The official release tables were readable through
  the research fetch tool, but that is not proof of runtime availability or
  usable publisher freshness; no events from that tool are inserted.
- BEA schedule, ICS and the officially linked
  `https://apps.bea.gov/API/signup/release_dates.json` returned HTTP **200**.
  The ICS publisher `Last-Modified` was **2026-07-13T12:09:32Z**; the JSON
  publisher timestamp was **2026-07-14T10:33:20Z**. Both are outside the
  24-hour policy; the JSON is not used as a silent freshness fallback.
  The ICS includes GDP advance **2026-10-29T12:30:00Z** and second estimate
  **2026-11-25T13:30:00Z**, consistent with 08:30 Eastern across the DST
  change. These remain scheduled events from a **STALE** source, not current
  verified trading evidence.
- No paid or third-party equivalent was automatically authorized, and no
  network restriction was bypassed. The runtime correctly remains partial/WAIT
  under these observed conditions.
- The actual aggregate adapter also returned the Fed publisher timestamp
  **2026-10-02T18:30:12Z**, which was **STALE** on October 5. Its next timed
  event was **2026-10-05T20:15:00Z**. A future event does not turn old publisher
  metadata into fresh evidence.

### Additional runtime investigation, October 6, 2026

Direct requests from the application environment confirmed:

- The official New York Fed monthly calendars returned HTTP **200**:
  `https://www.newyorkfed.org/research/calendars/i-oct26.html` and
  `https://www.newyorkfed.org/research/calendars/i-nov26.html`.
  They explicitly state that all release times are Eastern Time. The October
  page lists Consumer Price Index on October 14 at 08:30
  (`2026-10-14T12:30:00Z`); the November page lists Employment Situation on
  November 6 at 08:30 (`2026-11-06T13:30:00Z`). These are scheduled events,
  not published economic results.
- Neither the monthly pages, current-calendar page, nor the officially linked
  printer version supplied a publisher `Last-Modified` or explicit content
  publication/update timestamp. A HEAD request to the October page also
  returned 200 without `Last-Modified`. HTTP `Date`, `Expires`, the event's
  scheduled time, and the robots file's own modification time are not
  publication timestamps for these calendars.
- FRED's official release-calendar pages returned HTTP **200**, but did not
  supply a publisher modification timestamp. The tested public calendar JSON
  request did not provide usable future CPI events. Reachability alone does
  not establish a verified timed calendar.
- The BLS annual schedule and Department of Labor news page returned HTTP
  **403**. The public Fair Economy weekly JSON export also returned **403**.
  No challenge, proxy, alternative IP, or browser impersonation was used.
- The documented Trading Economics demonstration request for the US calendar
  returned HTTP **410**. FXStreet's own API documentation states that calendar
  endpoints require OAuth2; no token was extracted from its public website.
  The integration catalog search did not return a matching economic-calendar
  connector. No registration, subscription, or paid access was activated.

This investigation preceded the owner's explicit authorization of the
schedule-revalidation policy. Under that approved policy, the collector now
uses fixed current/next-month New York Fed pages when BLS cannot supply CPI or
Employment Situation. Only explicit BLS-linked titles and times are accepted.
Initial Claims is not a substitute for Employment Situation. Wrong months,
missing timezone/time, malformed dates, redirects and future publisher metadata
fail closed. No actual result or market-impact rating is inferred.

The real read-only adapter probe ran at **2026-10-06T17:16:20.992Z**:

| Category | Next scheduled release (UTC) | Actual publisher update |
| --- | --- | --- |
| Fed | 2026-10-06T20:15:00Z | 2026-10-02T18:30:12Z |
| CPI | 2026-10-14T12:30:00Z | Unknown (`null`) |
| Employment Situation | 2026-11-06T13:30:00Z | Unknown (`null`) |
| GDP | 2026-10-29T12:30:00Z | 2026-07-13T12:09:32Z |

All four were `OK` under the approved schedule policy. The CPI/employment
citations are the October/November New York Fed pages above. This verifies
calendar coverage, not released economic results, full feed/broker readiness,
orders or a functioning Five Brains/BERTO performance comparison.

Each source's publisher `Last-Modified` timestamp is retained as its observation
time; fetch time is not substituted. Strict/gateway publisher freshness remains
24 hours; approved official schedule checks expire after one minute.
These calendars are scheduled publisher events, not market prices,
forecasts, event-impact ratings, or a complete global economic-release calendar.
A source that does not meet freshness or parsing requirements remains `STALE`,
`INVALID`, or `UNAVAILABLE`; verification policy is explicit, never a silent
replacement of publisher metadata.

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
quotes within one minute; official schedule checks within one minute (strict/gateway
macro publication within 24 hours); SEC fundamentals within 120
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

## Private news interpretation and prepared professional providers

### Shared public calendar reads

Official calendar data is independent of the asset. The remote-source cache
shares it by provider/selection and source URL, deduplicating concurrent reads.
Complete snapshots last at most 60 seconds from the original check start;
failed/partial snapshots have a 10-second retry cooldown. The cooldown does not
turn missing coverage into usable evidence. Publisher `observedAt`, individual
coverage clocks/citations and the original top-level `checkedAt` are preserved.
Looking up a cached snapshot never refreshes its verification timestamp.

The periodic refresh groups identical scopes once and does not invalidate
still-fresh checks. Broker/account/quotes remain request-scoped; gateways and
fundamental feeds remain symbol-scoped. Public payloads are isolated on return
so consumers cannot mutate the shared source snapshot. Expired schedules still
produce partial/STALE coverage and WAIT until an actual recheck succeeds.

The concurrency tests cover four symbols, one fetch per official endpoint,
unchanged publication/check clocks, retry cooldown and recovery, missing GDP,
freshness expiry, refresh/request overlap, and separate gateway events and
broker contexts.

Source information is read and interpreted internally, not republished.
`/api/news` returns source-status metadata with empty items/conflicts/duplicates.
Asset responses omit source news text too, and the client guards against old
cached article responses. The server does not cache or persist article text;
it is request-scoped and discarded after interpretation. Only derived scores
and minimal citation/publication/verification evidence remain. There is no
article store retaining text beyond the trading task.

Expired/future news is discarded. Supersession requires an explicit publisher
event identity or the same article URL; a shared broad theme alone cannot erase
different economic releases.

Symbol-specific reports must be at most six hours old. They need fresh directly
corroborating publisher evidence within one hour of each other, or a validated
original agency dispatch through a licensed provider. A single original remains
single-source, not independently corroborated. Recent flash/preview reports
(within one hour) get priority among eligible reports; at most five distinct
stories contribute. Copies add no votes. Previews remain expectations, not
released results or proof of market impact.

`licensedNewsProvider.ts` provides a tested, disabled-by-default provisioning
seam for the later professional integration. No subscription is activated.
A server-side provisioner must confirm applicable usage rights and choose the
provider, HTTPS endpoint, publisher citation-host allowlist and optional
authorization header through the workspace secrets flow. Credentials must not
appear in URLs, client code or returned evidence.

JSON contract: `items[]` with id, title, summary, actual `publishedAt`, canonical
article URL, explicit symbols and sentiment; optional
`origin: { kind, sourceId, eventId }` declares original/syndicated provenance.
An original agency identity must match its actual ANSA/AP/Reuters article
domain. A newspaper copy cannot claim original-agency verification. Declared
wire origins prevent copies counting as independent sources. Redirects, bodies
over 512 KB, over 100 items, invalid dates/citations and expired news fail closed.
Professional data feeds internal interpretation only, not article publication.

ANSA's RSS conditions at `https://www.ansa.it/sito/static/ansa_rss.html`
distinguish noncommercial reader use from republication and other uses.
Prohibiting republication is not a blanket prohibition on reading/inference;
equally, free RSS is not assumed to authorize the platform's automated use.
ANSA ingestion is not activated pending suitable authorization. A consumer
website subscription is not assumed to grant professional API/processing rights.

### Owner decision, October 14, 2026: free public sources only

After reviewing ANSA professional and Reuters through LSEG Machine Readable
News, the owner selected **“Mantieni solo le fonti gratuite”**. Professional
ingestion remains disabled. No provider was selected, purchased, provisioned or
activated, and no credentials were requested. The generic JSON contract above
is a preparation seam, not a verified ANSA or LSEG native integration.

Research checked the following official pages:

- ANSA RSS usage conditions:
  `https://www.ansa.it/sito/static/ansa_rss.html`. These restrict free RSS to
  noncommercial reader use and require express authorization for other uses;
  being free does not itself authorize automated analysis.
- ANSA professional product directory:
  `https://www.ansa.it/corporate/it/prodotti.html`. No professional endpoint,
  payload format or applicable processing licence was provisioned.
- LSEG Machine Readable News:
  `https://www.lseg.com/en/data-analytics/financial-news-services/machine-readable-news`.
  The product describes Reuters-powered programmatic news, financial analysis,
  real-time delivery and JSON formats. Product descriptions do not establish
  this application's entitlement, price, contracted coverage or runtime access.

The integration catalog search returned no matching ANSA, LSEG/Reuters or
Dow Jones Newswires integration. Research-page access was not a runtime feed
test. No licensed publication clocks, provenance, account-symbol relevance or
trading results were verified. A future professional integration requires a
new owner decision and applicable usage rights before credentials or activation.
Public-feed evidence requirements, private interpretation, WAIT on missing
inputs and the prohibition on LIVE execution remain unchanged. This decision
does not establish an operational Five Brains/BERTO performance comparison.