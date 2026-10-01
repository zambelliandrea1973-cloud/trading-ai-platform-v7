# Berto DEMO comparison measurement

The comparison store now reads (without writing) the user's Berto rows from the
closed virtual-trade ledger alongside the Five Brains comparison rows. It never
backfills, edits, or repairs historical rows. A Berto close is eligible only
when its `closeEvidence.measurement` has the explicit contract:

```text
{
  "verified": true,
  "closureVerified": true,
  "currency": "USD",
  "pointValuePerUnit": number supplied by verified instrument terms,
  "initialCapital": configured comparison baseline,
  "initialStopPrice": positive stop price from the verified Berto order,
  "riskAmount": measured USD risk for this signal,
  "experimentId": "five-vs-berto-v1",
  "exitReason": "TRAILING_STOP",
  "evidence": "provider evidence reference"
}
```

This is a contract illustration, not a feed response or source of default
numeric values.

The measurement accompanies, but does not replace, the verified quote fields in
`closeEvidence`. Both execution quotes must match the recorded account and
`US500`, include a verified source/provider/evidence and account-symbol-scoped
source ID, and have timestamps no more than five seconds before their
respective recorded fill. Entry/exit fills are recalculated from executable
bid/ask and slippage; costs and persisted prices/P&L are compared back to that
evidence. Initial risk is recomputed as the absolute distance from the
executable open fill to the side-appropriate initial stop, multiplied by
quantity and point value; the claimed amount must match, quantity must not
exceed 50, and risk must stay within 2% of starting capital. The stop must
preserve Berto's 13-point initial stop and no more than two points of adverse
entry chase. Records lacking the required contract, still-open positions,
wrong experiment/account/symbol, and inconsistent measurements are not
counted.

The stable comparison identity is
`demo-v1:<encoded-user>:<encoded-strategy>:<encoded-signal-key>`. If a Berto row
with the same identity was previously imported into the comparison ledger, the
verified DEMO ledger is the canonical read and the import is not counted again.
Unverified legacy Berto comparison rows are excluded rather than rewritten.
`listWithAudit()` returns explicit per-row inclusion/exclusion reasons. The
existing `GET /api/strategy-comparison` snapshot includes the Berto-only
`measurementAudit` when (and only when) the current user has the Berto DEMO
entitlement. Every excluded row repeats `strategyId: "BERTO_GOLDEN_SETUP"`;
rows from another strategy are filtered before serialization. The API accepts
no user-supplied currency: Berto's experiment measurement is fixed to USD.

Capital must match the configured comparison baseline to the cent. The
calculation refuses to combine trades with mixed starting capital within one
strategy. Each strategy's equity, expectancy, costs and drawdown remain
independent. P&L is
`(close fill - open fill) * side * quantity * pointValuePerUnit - fees`.
Price-point slippage and midpoint-to-executable spread are converted to USD
using quantity and point value for cost reporting. The spread amount is
`(open spread + close spread) / 2 * quantity * point value`: each bid/ask fill
deviates from midpoint by half of its quoted spread. This spread cost is already
embedded in the executable fill P&L, so it is reported in `spreadCosts` /
`totalCosts` but is not subtracted a second time from P&L.

`verified`, `closureVerified`, provider identity, and evidence are attestations
from the configured evidence-producing worker, not proof established by the
comparison reader that the remote data provider actually observed an execution.
The reader independently checks record shape, timestamps, scope, arithmetic,
and consistency. It does not claim a bridge, Investing.com license, historical
fill feed, or Berto performance is operational unless those sources have been
independently configured and verified. Missing or untrusted data remains
excluded; LIVE and broker order submission are outside this path.