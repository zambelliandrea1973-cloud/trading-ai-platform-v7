# DEMO input and provenance matrix

This matrix reflects the actual validation performed by `strategyDemo.ts` and
the input types/optional inputs of `masterDecisionEngine.ts` and
`bertoGoldenSetup.ts`. It describes input availability, not a trading score or
recommendation. Missing, stale, future, duplicate, gapped, wrong-symbol, or
unverified inputs must leave a scheduler in `WAIT_DATA`; no score is invented.

## Berto Golden Setup

| Input | Requirement in current demo evaluator | Source / quality rules |
| --- | --- | --- |
| `accountId`, selected `symbol` | Required, explicit, non-empty | Explicit broker account and execution symbol. |
| `from`, `to` | Required valid UTC ISO timestamps; `from < to` | Bounds for native historical M1; do not replace candles with a quote. |
| `sessionDate` | Required `YYYY-MM-DD`, New York date | Caller/calendar supplied. Must correspond to requested session. |
| Native historical M1 | Required and non-empty | Every candle must match selected symbol; the 09:30 New York candle and continuous one-minute coverage through `to` are required. Source must remain native broker M1 (the current demo labels this `MT5_NATIVE_M1`). |
| Previous QQQ daily candle | Required OHLC with positive, internally consistent prices | Strategy rules identify QQQ / `INVESTING_COM` and use its previous daily candle. Existing demo currently only accepts `USER_SUPPLIED` provenance; the new adapter separately provides verified licensed-feed data and does not change that evaluator. |
| Previous US session | Required positive high/low/close and `complete: true` | Complete previous session range is required by `createBertoDailyPlan`. |
| `sessionKind` | Optional; defaults to `REGULAR`; `HALF_DAY` is accepted | `CLOSED` is not a valid evaluation kind. A closed market is not treated as an ordinary session. |
| Fill / execution price and spread | Not supplied by the demo's required-input set | Current evaluator deliberately does not simulate a fill when actual execution inputs are unavailable. |

The QQQ daily adapter requires an explicitly configured HTTPS JSON endpoint,
explicit license/verification evidence, and payload provenance. The caller
must provide both the target New York session date and the expected previous
US trading session date. The adapter does not guess an endpoint, infer a
trading calendar, use live quotes, or substitute any quote for native M1.

## Five Brains / master decision input

| Input | Requirement in current demo evaluator | Source / quality rules |
| --- | --- | --- |
| `horizon` | Required: `intraday`, `swing`, or `position` | Selects the configured master-engine weights. |
| `technical.score` | Required by demo: finite 0–100 number | The master type allows an absent score, but the DEMO wrapper requires a validated score before evaluation. Confidence is optional, finite 0–100. |
| `macroNews.score` | Required by demo: finite 0–100 number | Confidence is optional, finite 0–100. |
| `safety` | A safety object is required by the DEMO wrapper | All `SafetyContext` values are optional: daily loss, drawdown, consecutive losses, volatility shock, spread/slippage multiples, data health, broker connection, portfolio correlation, minutes to high-impact event, and risk score. Supplied numeric values must be finite; enum/boolean values are validated. |
| `market` | Required: non-empty symbol, valid UTC `observedAt`, positive price | Current wrapper marks it `USER_SUPPLIED`; this is contextual market data, not an M1 input or invented score. |
| Fundamentals | Optional in the master engine | Only evaluate when an explicit `FundamentalInput` is supplied; do not fill missing values with a score. |
| Statistical | Optional in the master engine | Only evaluate when an explicit `StatisticalInput` is supplied; do not fill missing values with a score. |
| Institutional context | Optional, comparison-only | The engine type explicitly says it cannot affect decision or size while in SHADOW mode. |

The master engine may re-normalize weights over the score candidates it receives;
that behavior does not relax the DEMO wrapper's explicit technical and macro/news
score requirements. The shared quality gate reports availability/provenance
only and never computes a score.

## Scheduler-facing quality API

`src/lib/demoInputQuality.ts` exports `DemoQualityInput`,
`DemoInputRequirement`, `DemoInputQualityResult`, `InputProvenance`, and
`evaluateDemoInputQuality({ inputs, requirements, now, marketOpen })`.
The result is `READY` only when required data, freshness, provenance, symbols,
interval continuity, and market-open constraints all pass. It also returns
`latestUpdatesBySource` for feed-health reporting and lists absent optional
inputs separately.

`src/lib/qqqPreviousDailySource.ts` exports
`createQqqPreviousDailySource(configuration, fetchJson)`. The returned
`getPreviousDaily({ sessionDate, previousSessionDate, now? })` gives either
`READY` with a validated daily candle, provenance, and a quality-gate input, or
`WAIT_DATA` with a reason. `fetchJson` receives only the exact configured
endpoint; the caller controls transport/authentication and must not configure
the adapter until license and feed verification are established.

## NYSE calendar boundaries

The built-in NYSE calendar supports 2000–2027. Its Independence Day early-close
rule applies only to a weekday July 3 session that is not itself a full-day
holiday; it does not infer a half-day on the weekday before the observed
holiday. This keeps July 2, 2026 and July 2, 2027 regular sessions, while
observed Independence Day closes July 3, 2026 and July 5, 2027. July 3, 2025
is a half-day. The January 9, 2025 National Day of Mourning for President
Jimmy Carter is an exceptional NYSE closure and is skipped when resolving the
previous session.

These rules follow NYSE's published [holiday and trading-hours calendar](https://www.nyse.com/markets/hours-calendars)
and official [2025 yearly trading calendar](https://www.nyse.com/publicdocs/ICE_NYSE_2025_Yearly_Trading_Calendar.pdf),
which identifies the July 3 early close. NYSE Regulation's [January 2, 2025
National Day of Mourning memo](https://www.nyse.com/publicdocs/nyse/markets/arca-options/rule-interpretations/2025/National_Day_of_Mourning_20250102.pdf)
documents the January 9 market closure.