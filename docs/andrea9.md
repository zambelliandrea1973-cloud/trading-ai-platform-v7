# Andrea9 — internal Axi DEMO simulation

Public label: **Andrea9**. Stable strategy identity: `STATISTICAL_MEAN_REVERSION_V1`.

Andrea9 is not a duplicate of BERTO 4's QQQ fade or the Five Brains statistical score.
It uses the owner's existing EUR DEMO account, paired PC and BERTO permission.
It sends **no broker orders** and exposes no LIVE control.

## Entry and exit

- Native, closed H1 and H4 candles only; EMA50, ATR14 (Wilder), population Z-score over 50 closes.
- Previous closed H1 must have Z ≤ −2 / ≥ +2. The next H1 must move toward zero, without crossing it.
- Initial hypotheses: absolute H4 EMA change over three bars / H4 ATR ≤ 0.5;
  current H1 ATR / the ATR twenty H1 bars earlier ≤ 2.
- Native H4 data is truncated at the H1 decision boundary. No forming candle, historical replay fill,
  or signal more than five minutes old can open a position.
- Stop 1.5 ATR from the estimated slipped entry; target the signal's EMA50.
  Net expected reward / reserved risk must be ≥ 1.2.
- One position across US500 and US100. Use the existing cash contract selection (USTECH),
  never guess a futures replacement when mapping is ambiguous.
- Exit on SL, EMA target or 48 actual closed H1 bars after entry.
  Ambiguous M1 SL/TP hits use the stop first. Gaps may exceed planned risk.

## Capital, exposure and costs

Initial virtual capital €5,000. Cash/equity evolve with recorded PAPER outcomes and are never reset on restart.
Risk per entry is at most 0.5% of the lower of virtual equity and actual Axi equity.
The read-only Windows endpoint uses MT5 `order_calc_profit` and `order_calc_margin` for the proposed side,
entry, stop and volume; minimum lots that exceed budget are rejected.

Andrea9 rejects excessive spread, insufficient free margin, unprotected or unverifiable native exposure,
same-symbol overlap, unknown/high correlation (absolute 50 aligned-return correlation ≥ 0.8),
aggregate planned risk above 5%, and daily equity loss ≥ 2%. Daily reference starts at the first verified
Andrea9 snapshot for that Rome calendar day, not an invented midnight account value.
Other PAPER positions are included where their recorded risk and contract can be verified.
These checks gate Andrea9 only, not other bots; they are not a new atomic account-wide allocator.

Default commission is an explicit estimate of €1/lot/side; slippage is 0.02 ATR per side.
Negative swap must be convertible from native points or account-currency mode (or swap-disabled mode).
Other swap modes block entry. Reserve thirty negative daily units for sizing.
Realized PAPER financing conservatively charges three negative daily units per elapsed 24 hours,
without positive swap credits. These are conservative estimates, not actual Axi fills/charges.

## Operation and provenance

An independent, leased PAPER worker avoids blocking BERTO's execution cycle.
Existing active BERTO PAPER owners are enrolled once; a paused Andrea9 is never automatically resumed.
The global PAPER pause also pauses Andrea9 entries; existing exposure is managed until closed.
Book updates and append-only journal events commit atomically under the valid lease.
Stale leases, pause races, missing M1 recovery coverage and changed account/PC bindings cannot erase exposure.

The existing Windows bridge needs the additive `statistical-h1-h4-risk-readonly-v1` capability.
Until that capability is actually available, report `WAIT_CAPABILITY`, preserve history and never invent a feed.
No automatic Windows installation or re-pairing is authorized. The existing downloadable bridge package
includes the extension and preserves the existing launcher/configuration workflow.

## Research status

**Not out-of-sample validated.** The initial filters and net reward/risk threshold are configurable hypotheses,
not optimized or proven-profitable parameters. Five-year history, a no-edge baseline, walk-forward optimization,
regime/direction breakdowns, confidence intervals and sensitivity analysis require a separate verified dataset.
No results for those studies are fabricated or shown as completed.

The Andrea9 operating snapshot is not a research archive: it requests at most 500 closed H1 bars and 300 H4
bars, which cannot establish five years of coverage. The paired bridge's native `rates` range request is limited
to seven calendar days, so a full study would need a resumable, provenance-checked collection using that same
bridge and the exact account mappings (US500 and USTECH). The current workspace has no verified research
dataset recorded; actual coverage dates and candle counts are therefore deliberately reported as unavailable.

The report keeps the proposed research split visible but marks it **not run**: chronological 24-month training
and six-month test windows, with a 48-H1-bar purge at each boundary, training-only parameter selection, and a
same-opportunity random-direction baseline. This methodological outline is not a backtest implementation or
result. The configured €1/lot/side commission, 0.02 ATR/side slippage, and 30-day negative-swap reserve at
three units/day remain estimates, not confirmed historical broker costs. No PF, drawdown, expectancy, trade
count, confidence interval, sensitivity, or subgroup result is inferred from PAPER observations.

The owner-authenticated archive-check action now reads one six-day native H1/H4 window near the five-year
boundary on the already paired outbound device, for US500 and USTECH only. It reports exact mappings, returned
candle counts and UTC endpoints without storing prices or sending orders. A successful boundary sample proves
only that those requests returned data; it does not establish five-year coverage, session completeness or
profitability, and it does not start the walk-forward study. The full historical collection and out-of-sample
analysis remain unrun until the archived series can be collected and quality-checked.
