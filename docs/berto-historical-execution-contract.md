# Berto historical execution-evidence contract

## Operational status

No external historical execution provider is currently confirmed or operating for this path. Do not report Berto DEMO execution-evidence collection as active until an authorized provider, its license, its account/symbol scope, and its contract/cost data have been independently confirmed and explicitly configured. With configuration absent or invalid, the source returns `WAIT_DATA`; it does not submit MT5 or LIVE orders.

The history provider supplies executable US500 bid/ask ticks and USD contract/cost evidence. Trailing-stop observations are supplied separately by the current cycle's account-bound, authenticated MT5 native M1 candles. Those native bars must carry `mt5-terminal` / `native-rates` provenance. The replay uses bid candle highs/lows only when the bar's `timestamp + 60 seconds` close boundary has passed. It excludes the entry minute, never treats candle OHLC as an executable fill, and uses contemporaneous provider ticks for stop and forced-session fills.

## Operator configuration

The source is disabled unless all of the following are explicitly configured:

| Environment variable | Requirement |
| --- | --- |
| `DEMO_BERTO_EXECUTION_HISTORY_ENDPOINT` | Explicit HTTPS JSON endpoint. URL user-info/password is rejected. |
| `DEMO_BERTO_EXECUTION_HISTORY_ALLOWED_HOSTS` | Comma-separated exact hostnames; the endpoint host must match one. Wildcards are not supported. |
| `DEMO_BERTO_EXECUTION_HISTORY_SOURCE` | Non-empty source name; the payload's `provenance.source` must match exactly. |
| `DEMO_BERTO_EXECUTION_HISTORY_LICENSED` | Must be the literal string `true`. This is an operator attestation, not automated license verification. |
| `DEMO_BERTO_EXECUTION_HISTORY_VERIFIED` | Must be the literal string `true`. This is an operator attestation, not automated provider verification. |
| `DEMO_BERTO_EXECUTION_HISTORY_VERIFICATION_EVIDENCE` | Non-empty operator-supplied evidence describing the independent verification and license basis. |
| `DEMO_BERTO_EXECUTION_HISTORY_MAX_GAP_MS` | Positive integer, no greater than 5,000 milliseconds. Larger values fail closed. |
| `STRATEGY_LAB_INITIAL_CAPITAL` | Optional positive USD starting capital, maximum 1,000,000,000. If unset, the code uses 5,000. |

The HTTP timeout is fixed at 5 seconds and the maximum response body is fixed at 1,000,000 bytes. Redirects are rejected. The parser accepts at most 50,000 ticks. There is no configurable authentication-header mechanism; do not put credentials in the endpoint URL.

## Request

The service sends `GET` to the configured endpoint with these URL query parameters:

```text
accountId=<explicit bound DEMO account>
symbol=US500
sessionDate=YYYY-MM-DD
sessionKind=REGULAR|HALF_DAY
from=<UTC ISO-8601 timestamp>
to=<UTC ISO-8601 timestamp>
```

The query contains no Clerk/user identity. `from` is the pending Berto touch time and `to` is the requested historical cycle-window end. The source validates the date, New York session scope, account, symbol, UTC bounds, and that the window is not future-dated before making a request.

## Required JSON response

The body is one JSON object with this shape; numeric values must be finite:

```json
{
  "accountId": "account-123",
  "symbol": "US500",
  "sessionDate": "2025-06-03",
  "from": "2025-06-03T14:30:00.000Z",
  "to": "2025-06-03T14:31:00.000Z",
  "currency": "USD",
  "contract": {
    "currency": "USD",
    "verified": true,
    "pointValuePerUnit": 1,
    "minimumLot": 0.1,
    "lotStep": 0.1,
    "maximumLot": 50
  },
  "provenance": {
    "source": "operator-configured-source-name",
    "provider": "provider and data product",
    "sourceId": "account-123:US500:provider-session-reference",
    "verified": true,
    "licensed": true,
    "coverageComplete": true,
    "evidence": "Provider/license/scope evidence reference",
    "publishedAt": "2025-06-03T19:55:00.000Z",
    "coverageFrom": "2025-06-03T14:30:00.000Z",
    "coverageTo": "2025-06-03T14:31:00.000Z"
  },
  "ticks": [
    {
      "timestamp": "2025-06-03T14:30:00.000Z",
      "bid": 5007.8,
      "ask": 5008,
      "spread": 0.2,
      "slippage": 0.1,
      "feesUsdPerLot": 0.25
    }
  ]
}
```

The values above only illustrate field names and units; they are not provider data or operating configuration.

### Validation and units

- `accountId`, `symbol`, `sessionDate`, `from`, and `to` must exactly match the request. `symbol` is fixed to `US500`; response `currency` and `contract.currency` are fixed to `USD`.
- The contract must affirm `verified: true`, and its positive `pointValuePerUnit`, `minimumLot`, `lotStep`, and `maximumLot` must be internally usable. `pointValuePerUnit` means USD per 1.0 US500 price move per broker lot. Lot minimum must align to the lot step.
- `provenance.source` must equal the configured source. `verified`, `licensed`, and `coverageComplete` must be literal `true`; `provider`, `sourceId`, and `evidence` must be non-empty. The source identifier must begin with `<accountId>:US500:`. Publication time cannot be later than the request time, and the coverage bounds must exactly equal `from` and `to`.
- `ticks` must be non-empty, strictly ascending, unique, within the requested scope, and within the dated New York session. Timestamps use UTC ISO-8601 with `Z`. The first tick may be no more than the configured gap after `from`, each inter-tick gap must be within that limit, and the last tick may be no more than that limit before `to`.
- `bid` and `ask` are positive executable prices with `ask >= bid`; `spread` is the quoted `ask - bid` in US500 price points. `slippage` is non-negative adverse price movement in US500 points per side. `feesUsdPerLot` is non-negative USD commission per lot per side. Both open and close costs are measured; slippage is handled separately from the raw spread/chase rules.
- For regular sessions, ticks are limited to 09:30–15:55 New York time; half-day sessions use 09:30–12:55. A position is force-closed only using the first executable tick from the scheduled close boundary through five seconds after it. Missing that timely quote leaves the position unrecorded (`WAIT_DATA`).
- The history payload does not replace the MT5 M1 input. For each trailing update, a complete, verified native M1 candle strictly after the entry candle is considered only at its close boundary. Missing close-boundary candles fail closed; neither an M1 candle price nor a theoretical stop price is recorded as an executable fill.

Provider claims such as license, contract correctness, and `coverageComplete` still require operator due diligence. The parser's bounds and consistency checks do not independently authenticate the provider or prove its license.