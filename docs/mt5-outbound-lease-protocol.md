# Axi/MT5 outbound protocol 2

## Scope and safety

This change is transport-only. Trading strategies, Risk Brain, exposure limits,
the ten-second quote-age limit and the LIVE block are unchanged. The bridge
still permits only its explicitly bound Axi DEMO account.

No lease expiry, caller timeout, lost ACK, reconnect or restart requeues an
execution command. An uncertain native effect must be reconciled against MT5.
The existing SQLite intent journal remains authoritative for local order
idempotency; a pending journal entry blocks another `order_send()`.
Every attempted native call retains its result, including a definite broker
refusal. Replaying that same intent cannot become a new submission after a lost
ACK. Preflight refusals, before any `order_send()`, remain distinguishable.

## Three independent deadlines

1. **Caller deadline:** the API stops waiting within its original budget, capped
   at ten seconds. Database reads and clock changes cannot extend this wait.
2. **Execution validity (`expiresAt`):** immutable. A read retains its original
   budget; BERTO commands retain their existing fifteen-second transport
   validity and the embedded intent's potentially earlier expiry.
3. **Result-collection lease (`resultCollectionUntil`):** sixty seconds from
   claim. This permits collecting an already-started command's outcome, not
   starting a stale operation or treating an old quote as current.

Caller expiry may expire a still-queued, operationally expired command. It
does not revoke an existing claim or overwrite the original execution expiry.
Lease expiry is terminal; it never grants another worker permission to execute.

## Claim and execution

Each claim receives a random 256-bit `claimToken`, associated with its command
and authenticated device. Only its SHA-256 hash is stored. PostgreSQL row locks
and conditional state changes prevent concurrent claims of one command.
Validity is rechecked after database waiting.

Poll responses contain the server's remaining execution and collection budgets.
The bridge subtracts the whole observed poll roundtrip conservatively, then
uses monotonic local deadlines. It does not rely on the PC's UTC clock to extend
these transport budgets. It checks expiry before handling, after waiting for
native access, and immediately before `order_send()`. The original intent
expiry is also checked immediately before that call.

An operation started while valid may finish later. Its outcome is collected
within the result lease and marked late when recording exceeds the caller's
deadline. Late reads cannot satisfy the caller, populate native market copies,
or renew terminal-health proof.

## Result identity and ACKs

Every result requires device authentication and the correct claim token.
The status code and recursively key-sorted JSON body form the result digest.
One PostgreSQL transaction records the terminal result and its digest.

- First matching delivery: `accepted:true, duplicate:false, late:<flag>`.
- Same result and claim again: the stored ACK, with `duplicate:true`.
- Different status/body, wrong claim or wrong device: conflict; no overwrite.
- First delivery after collection closes: expired; no fresh result.

Matching ACK replay remains available after lease expiry while the command's
existing one-hour retention record remains. It never calls a native handler.
The client makes at most three attempts to submit the **same result envelope**
within the collection budget. Redirects, authentication failures and terminal
conflicts are not retried. This is not an execution retry.

A process crash can still leave an outcome uncertain. The transport does not
claim to provide exactly-once broker execution: the persistent intent journal
and MT5 reconciliation prevent an uncertain order being submitted again.

## Metrics

Server structured events contain no payloads, tokens or intent query strings:

- `mt5_outbound_enqueue`: database operation duration.
- `mt5_outbound_poll_claim`: original queue duration and claim database duration.
- `mt5_outbound_result`: receipt timestamp, accepted/duplicate/conflict state,
  late classification and result database duration.
- `mt5_outbound_expired_before_claim`: committed count, grouped by device.

Opt-in bridge JSONL contains poll roundtrip, server queue/claim durations,
monotonic handler duration, result HTTP duration and numbered receipt attempts.
Database durations include query roundtrips and lock waiting; they are not
measurements of Internet latency. These overlapping metrics are not additive.

## Compatibility and rollout

Protocol-1 or unidentified clients may continue reporting identity but receive
no executable commands. Protocol 2 requires `outbound-lease-v2`. The new bridge
package preserves the existing Windows pairing and intent journal.

Publication is a separate approval step. Coordinate the server schema/release
and Windows package, first draining or reconciling any in-flight trading
intent. Do not install the new client against an old server and assume it is
operational. Never reset pairing or the journal as an upgrade shortcut.

Verification uses offline native-terminal fixtures and an isolated disposable
PostgreSQL database; it does not send broker orders or prove real-PC latency.
