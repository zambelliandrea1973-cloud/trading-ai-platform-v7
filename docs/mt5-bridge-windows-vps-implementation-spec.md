# Windows/VPS bridge implementation specification: native candle reads

**Status: local read-only implementation, not deployed or broker-verified.**
`tools/mt5-readonly-bridge/bridge.py` implements the local read endpoints with
standard-library tests against a fake terminal. It has no order endpoints.
The outbound transport and Windows launchers now accompany the bridge;
actual Windows installation and Axi DEMO validation remain incomplete.
See `docs/mt5-outbound-contract.md`. The temporary Cloudflare launcher was withdrawn before delivery:
the required connection must retain its configuration across PC restarts.
Do not claim platform connectivity or verified native history from these tests.

## Safety boundary

- Expose only authenticated, read-only `GET symbols` and `GET rates` handlers
  for this feature. Require the existing `x-mt5-bridge-key` secret using
  constant-time comparison and HTTPS at the trusted reverse proxy.
- Never expose an order, trade, position-modification, or execution handler.
- Do not accept client-supplied arbitrary MT5 names as authority to select an
  instrument. Resolve the requested normalized symbol from an explicit,
  account-scoped mapping built from the connected terminal's symbol inventory.
- Do not guess broker suffixes, aliases, or names. If `US500` has no configured
  exact mapping for the connected account, fail closed.
- Only read native terminal rates (for an MT5 EA bridge, `CopyRates` or an
  equivalent native rates API). Do not derive bars from quotes or fabricate
  missing bars.

## `GET /api/symbols?accountId=...`

The implementation must obtain the current connected account from the
terminal, not from the query string. Compare its stable external login/account
identifier with `accountId`; return a non-success response on mismatch or when
the terminal is disconnected. Enumerate the connected account's actual
available instruments and publish explicit mappings configured for that
account. Each mapping identifies a normalized platform symbol, exact terminal
symbol, and supported timeframes. Do not publish a guessed mapping.

Example successful response:

```json
{
  "accountId": "12345678",
  "symbols": [
    {
      "symbol": "US500",
      "brokerSymbol": "EXACT NAME FROM THIS TERMINAL",
      "timeframes": ["M1"]
    }
  ]
}
```

Return exactly one mapping for a normalized symbol. If configuration or
inventory produces duplicates, leave the ambiguity visible as a failure (the
API server rejects duplicate mappings). `brokerSymbol` must correspond to an
instrument the connected terminal can select; the mapping is account-specific
and must be recalculated after account changes.

## `GET /api/rates`

Required query fields:

```text
accountId=<external account id>
symbol=<exact brokerSymbol from this account's symbols response>
normalizedSymbol=<normalized symbol, e.g. US500>
timeframe=<MT5 timeframe, e.g. M1>
```

Exactly one selector is required:

```text
from=<UTC ISO timestamp>&to=<UTC ISO timestamp>
```

or:

```text
count=<positive integer>
```

For every request, re-check the connected terminal account and resolve the
normalized symbol again against that account's explicit mapping. Require the
query broker `symbol` to match that resolved name exactly, and require the
requested timeframe to be listed for the mapping. Never trust an account or
symbol verification performed only in an earlier HTTP request.

### Handler pseudocode

```text
authenticateReadOnlyRequest(x-mt5-bridge-key)
account = terminal.connectedAccount()
require account.externalId == query.accountId
mapping = accountSymbolMappings[account.externalId]
  .singleOrFail(query.normalizedSymbol)
require mapping.brokerSymbol == query.symbol
require mapping.timeframes contains query.timeframe
require exactlyOneOf(validFromToRange, positiveCount)

rates = terminal.copyNativeRates(
  mapping.brokerSymbol,
  mapToNativeTimeframe(query.timeframe),
  requestedRangeOrCount
)
require rates are complete, non-empty, strictly chronological
return accountId, normalizedSymbol, brokerSymbol, timeframe,
  provenance={source:"mt5-terminal", dataType:"native-rates"},
  candles=[UTC timestamp, OHLC, tickVolume]
```

This section describes the implementation contract. The adapter
accepts each candle's volume as either `tickVolume` or `volume`. For `M1`,
timestamps must be UTC minute starts. Every candle must have finite OHLC,
nonnegative finite volume, and a consistent high/low envelope.

For ranges, return the complete native history available for the inclusive
`from`/`to` bounds. For count queries, return at most the requested number of
bars and fail rather than silently truncating. If the requested history has not
been loaded in the terminal, the broker symbol is unavailable, the request is
outside available history, or the terminal cannot prove completeness, return an
explicit non-2xx response. Do not return a successful empty/partial result.
Previous-session history is a normal range read: callers provide UTC session
bounds and the bridge returns native bars for those bounds.

## Deployment and verification checklist

1. Configure the exact `US500` normalized-symbol mapping against the instrument
   name discovered on the target Axi demo account. Do not copy an instrument
   suffix from another account or broker.
2. Confirm `/symbols` changes or fails closed when the account changes and
   reports `M1` only when terminal history access is available.
3. Compare a `GET /api/rates` M1 sample and an entire previous-session range
   against the terminal's native chart/history, including UTC timestamps,
   OHLC, and tick volume. Verify missing-history and truncation failures.
4. Verify wrong account, wrong broker symbol, duplicate mapping, unsupported
   timeframe, invalid selector, and bad API key are rejected.
5. Confirm the deployed bridge has no order/execution handler for this feature.

Until this checklist is performed against the actual Windows/VPS service,
neither the symbols endpoint nor the native-rate provenance marker is
externally verified. The API server validates the response contract but cannot
independently prove that a remote bridge actually used native terminal history.