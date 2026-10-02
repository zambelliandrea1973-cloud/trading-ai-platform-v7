# Axi / MetaTrader 5 bridge protocol

The trading platform stays in `paper` mode even when the bridge is healthy.
There is no LIVE order endpoint in this release.

For a PC with changing network/provider/IP, use the separately authenticated
outbound polling transport in `docs/mt5-outbound-contract.md`. It retains the
paired device identity, requires no public Windows endpoint or tunnel, and
remains read-only. The HTTPS bridge configuration below remains the legacy
pull transport; switching to outbound does not remove its security checks.

## Server configuration

Set these values only in the API server's secret/environment configuration:

| Variable | Purpose |
| --- | --- |
| `MT5_BRIDGE_URL` | HTTPS base URL of the Windows/VPS bridge, for example `https://mt5-bridge.example.net/api/` |
| `MT5_BRIDGE_API_KEY` | Shared bridge key; never place it in the frontend, source code, or database |
| `MT5_BRIDGE_ALLOWED_HOSTS` | Comma-separated bridge hostname allowlist, for example `mt5-bridge.example.net` |
| `MT5_BRIDGE_ALLOWED_IPS` | Comma-separated IP allowlist allowed to call the platform heartbeat endpoint |
| `BROKER_READ_API_KEY` | Separate key for operators consuming normalized account, quote, position, and history endpoints |
| `BROKER_READ_ALLOWED_IPS` | Comma-separated operator network allowlist for broker data endpoints |
| `CORS_ALLOWED_ORIGINS` | Optional comma-separated origins permitted to make cross-origin API requests; CORS is disabled by default |
| `MT5_BRIDGE_TIMEOUT_MS` | Optional outbound request timeout; defaults to `5000` |
| `MT5_BRIDGE_HEARTBEAT_TTL_MS` | Optional freshness window; defaults to `30000` |

The adapter will not contact a bridge unless URL, key, and host allowlist are
all present. A bridge URL with embedded credentials, a non-HTTPS protocol, or a
hostname outside the allowlist is rejected. Redirects are rejected so an
allowlisted hostname cannot forward the shared key elsewhere.

## Bridge-facing endpoints

The Windows/VPS service exposes these read-only JSON endpoints below
`MT5_BRIDGE_URL`. Each request from the platform includes the
`x-mt5-bridge-key` header.

| Endpoint | Response envelope |
| --- | --- |
| `GET health` | `{ "status": "healthy", "bridgeVersion": "1.0.0", "heartbeatAt": "2026-08-24T12:00:00.000Z" }` |
| `GET quotes?symbols=EUR%2FUSD,XAU%2FUSD` | `{ "quotes": [{ "symbol": "EUR/USD", "bid": 1.08, "ask": 1.0801, "timestamp": "..." }] }` |
| `GET account` | `{ "account": { "externalAccountId": "…", "balance": 0, "equity": 0, "currency": "USD" } }` |
| `GET positions` | `{ "positions": [{ "ticket": "…", "symbol": "EUR/USD", "type": "buy", "volume": 0.01, "openPrice": 1.08, "openTime": "…" }] }` |
| `GET history?from=<ISO>&to=<ISO>` | `{ "history": [{ "ticket": "…", "symbol": "EUR/USD", "type": "sell", "volume": 0.01, "openPrice": 1.08, "openTime": "…", "status": "closed" }] }` |
| `GET symbols?accountId=<externalAccountId>` | Account-scoped symbol inventory and explicit normalized-to-broker mappings; exact contract below |
| `GET rates?accountId=<externalAccountId>&symbol=<exact broker symbol>&normalizedSymbol=<platform symbol>&timeframe=<MT5 interval>&from=<UTC ISO>&to=<UTC ISO>` | Native MT5 rates; alternatively use `count=<positive integer>` instead of `from`/`to` |

The adapter accepts `externalId`, `ticket`, or `id` as the external identifier;
it accepts `side` or MT5-style `type` for direction. It rejects missing,
non-finite, or malformed values rather than silently guessing.

### Account-verified native candles (read-only)

The candle adapter requests terminal rates only; it never constructs candles
from quotes. Before every rates request it checks `GET account` and
`GET symbols?accountId=...`. The `accountId` must equal
`account.externalAccountId` and the symbols response `accountId`. The adapter
uses only the exact account-scoped `brokerSymbol` returned by the symbols
endpoint. It does not guess suffixes, aliases, or broker instrument names.

The symbols endpoint must return the exact normalized symbol mapping and list
the requested timeframe as available:

```text
GET symbols?accountId=12345678
```

```json
{
  "accountId": "12345678",
  "symbols": [
    {
      "symbol": "US500",
      "brokerSymbol": "<exact name discovered in this account's MT5 terminal>",
      "timeframes": ["M1"]
    }
  ]
}
```

The `brokerSymbol` example is intentionally a value supplied by the account's
inventory, not an assumed suffix. Return one mapping per normalized symbol;
ambiguous mappings are rejected. No match, wrong account, or unsupported
timeframe must not be silently resolved.

`GET rates` takes `accountId`, exact `symbol` (the verified broker name),
`normalizedSymbol`, and `timeframe`. It takes exactly one selector:
either `from` and `to` together, or `count`. Range bounds are UTC ISO strings
ending in `Z`, with `from < to`; returned timestamps are UTC and lie within the
inclusive range. A count is a positive integer maximum. The platform currently
uses this generic contract for `US500` / `M1`, including reading a previous
session by passing that session's UTC `from` and `to` bounds. The session
calendar and UTC bounds are determined by the caller; the bridge returns
terminal history for the requested interval and does not invent bars.

The bridge must return the complete native set available for the requested
range/count, not a partial page. The terminal must have loaded enough history.
An empty array, an unavailable/incomplete range, or a count that would truncate
the result must be an explicit non-success response.

The successful JSON response has this exact envelope and candle shape:

```json
{
  "accountId": "12345678",
  "normalizedSymbol": "US500",
  "brokerSymbol": "<same exact account-verified MT5 symbol>",
  "timeframe": "M1",
  "provenance": {
    "source": "mt5-terminal",
    "dataType": "native-rates"
  },
  "candles": [
    {
      "timestamp": "2026-08-24T12:00:00.000Z",
      "open": 6500.1,
      "high": 6501.4,
      "low": 6499.8,
      "close": 6500.9,
      "tickVolume": 217
    }
  ]
}
```

`volume` may be used instead of `tickVolume`, but must be the terminal's
per-bar volume field. `timestamp` is the UTC start time of the bar. Every rate
must be a complete native OHLC bar with finite prices, nonnegative finite
volume, and a valid high/low envelope. Candles must be strictly ordered.
Response account, normalized symbol, broker symbol, and timeframe must match
the request and previously verified mapping. The provenance marker is required;
the API adapter adds its own retrieval timestamp and known bridge version to
the normalized response. This endpoint is read-only and adds no order or LIVE
capability. `getM1Candles` remains as a compatibility API, projecting generic
US500/M1 native rates into its historical result shape.

The normalized data endpoints are internal operator endpoints. Each needs
`x-broker-read-key` and a source address in `BROKER_READ_ALLOWED_IPS`; do not
expose this key in the web app.

## Inbound heartbeat

The bridge should also POST to:

```text
/api/broker/mt5/heartbeat
```

It must provide `x-mt5-bridge-key` and originate from an address in
`MT5_BRIDGE_ALLOWED_IPS`. The body may include:

```json
{
  "bridgeVersion": "1.0.0",
  "status": "healthy",
  "heartbeatAt": "2026-08-24T12:00:00.000Z"
}
```

The System Status page exposes the bridge health, last heartbeat, version, and
recent audit events. Authentication failures, non-allowlisted requests, and
invalid heartbeat payloads are rejected without updating that state.

## Paper validation checklist

1. Configure a dedicated Axi demo/PAPER account in the MT5 terminal.
2. Add the bridge hostname and the bridge source IP explicitly to the
   allowlists; do not use broad public ranges.
3. Confirm the system page reports a fresh heartbeat and `PAPER only`.
4. Compare normalized quotes, account totals, positions, and history with the
   terminal using a read-only session.
5. Keep `executionEnabled: false`; any transition toward LIVE execution needs a
   separate security and operational review.