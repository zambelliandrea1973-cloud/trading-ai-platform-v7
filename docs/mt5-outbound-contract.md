# MT5 outbound polling bridge contract

> Outbound protocol 2: see `mt5-outbound-lease-protocol.md` for the authoritative
> claim lease, separate deadlines and idempotent result delivery. Those rules
> supersede legacy timeout/result-once descriptions below. Publication and the
> paired Windows upgrade require a coordinated, separately approved rollout.

This transport lets the Windows worker initiate HTTPS requests to the API. It
does not need a public inbound address, Cloudflare tunnel, or stable home/work
IP address. The existing inbound `/broker/mt5/heartbeat` key and IP allowlist
are unchanged and remain independent.

The API exports `mt5OutboundMachineRouter` for the unauthenticated machine
endpoints and `mt5OutboundRouter` for owner-session routes. Mount the former
before the main `requireAuth` middleware and the latter after it.

## User pairing and status

These endpoints require the normal authenticated user session:

### `POST /api/broker/mt5/outbound/pairing`

Send no body (an empty JSON object is also accepted). Returns `201`:

```json
{
  "pairingCode": "<one-time random code>",
  "expiresAt": "2026-08-24T12:10:00.000Z"
}
```

The pairing code is scoped to the signed-in owner, valid for ten minutes, and
stored only as a SHA-256 hash. An owner can have only one live code. Enrollment
consumes it once.

### `GET /api/broker/mt5/outbound/device-status`

Returns only the signed-in user's devices:

```json
{
  "devices": [{
    "deviceId": "<operator-configured device id>",
    "status": "paired",
    "pairedAt": "2026-08-24T12:00:00.000Z",
    "lastSeenAt": null,
    "lastAccountId": null
  }]
}
```

The device token and pairing code are never included in status.

## Windows worker wire protocol

Use the API origin with the `/api` base path. JSON requests use
`Content-Type: application/json`. Do not log the pairing code or device token.

### Enroll once

`POST /api/broker/mt5/outbound/enroll`

```json
{ "pairingCode": "<code entered from authenticated UI>" }
```

On `201`, save the returned `deviceId` and `token` in the Windows host's
protected local configuration. This is the only time the token is returned:

```json
{ "deviceId": "<id>", "token": "<256-bit random credential>" }
```

Never send the token in a URL, log, or MT5 request. Only a SHA-256 hash is
stored server-side.

### Poll and execute

Poll periodically (recommended every 1–2 seconds):

`POST /api/broker/mt5/outbound/poll`

Header: `x-mt5-device-token: <saved token>`

```json
{ "deviceId": "<saved device id>" }
```

New clients may also send optional `clientIdentity`, containing only
`bridgeRelease` (semantic version), `bridgeBuildId` (canonical `sha256:` code
hash, or null if unavailable), `bridgeProtocol` (positive whole number), and
`bridgeCapabilities` (bounded public capability identifiers). This identity is
frozen at process start and sent before any MT5 call. It contains no terminal
data, configuration, account details or credentials; authentication remains
exclusively in the device header. The server timestamps receipt and persists
an explicit four-field projection on that authenticated device.

Legacy polls with only `deviceId` remain valid and do not renew prior identity
evidence. Legacy successful health responses remain a fallback if no polling
identity exists. The owner's device status projects `installation` separately
from `terminal`: UNKNOWN, UNREACHABLE, DEMO_UNVERIFIED, DEMO_VERIFIED or
READS_AVAILABLE. Both diagnostics expire after 90 seconds; UI contact additionally
requires a poll within 30 seconds. Read availability requires an independent
recent, clock-qualified native read report, not polling identity. Newer health
failures supersede older read successes. Safe health failures can include
`terminalState` (UNREACHABLE or DEMO_UNVERIFIED) without native exception details.
No update, re-pairing, terminal readiness or order authorization is implied by
missing identity or by identification alone. Updates remain manual.

The response contains zero or one command:

```json
{
  "commands": [{
    "id": "<command id>",
    "path": "account",
    "expiresAt": "2026-08-24T12:00:15.000Z"
  }]
}
```

The packaged Windows worker calls its local `BridgeService` directly; it does
not open a local HTTP listener. Preserve the read `path` and query string.
Allowed paths are
`health`, `account`, `positions`, `history`, `quotes`, `quote`, `symbols`,
`rates`, and `rates/m1`. They are read-only. Do not implement or dispatch
orders, `demo/orders`, order context, or any other path. Return the upstream
HTTP status and JSON response as the command result:

`POST /api/broker/mt5/outbound/result`

Header: `x-mt5-device-token: <saved token>`

```json
{
  "deviceId": "<saved device id>",
  "commandId": "<claimed command id>",
  "statusCode": 200,
  "body": { "account": { "externalAccountId": "12345678" } }
}
```

The worker must not acknowledge an unclaimed command or retry a result after
success. Results are accepted only once, from the same paired device that
claimed that command, and before expiry. The response is
`{ "accepted": true }`. Poll/result requests without the token fail with
`401`; invalid requests fail with `400`; stale results fail with `410`; wrong
device, unclaimed command, and replay fail with `409`. Result JSON is bounded
to 2 MiB and path/query length is bounded.
Native rates batches with hundreds of M1 bars fit this result limit.
Native M1 timestamps are candle opening times. The Five Brains collector reads
from the opening of the minute 24 hours ago through the opening of the last
fully completed minute, inclusively. It never requests the forming minute.
The Windows bridge excludes forming M1 bars and requires actual native
boundary evidence: a closed bar spanning a between-minute end is sufficient,
but an unfinished bar is not. Missing boundary history still fails explicitly.
Completed/expired queue rows are retained for up to an hour, then removed
opportunistically during later enqueues; stale claims are marked expired
before cleanup.

If the API or network is unavailable, keep retrying polls with backoff; an
expired command is not replayed. Re-enrollment is needed only after a new
device identity is intentionally paired.

## Identity and environment setup

The server uses outbound transport only when
`MT5_BRIDGE_TRANSPORT=outbound` **and** `MT5_OUTBOUND_DEVICE_ID` is explicitly
configured by an operator. It fails closed if that device does not exist or
is not paired. Requests cannot select or override the device ID. The normal
HTTP bridge remains the default when the transport variable is unset.

The Windows worker must persist its enrolled device ID and token across
restarts and networks. It must pin its expected MT5 account identity locally:
verify the connected account before every session/reconnect and fail closed
on an account or terminal identity change until an operator re-pairs/reviews
it. Never auto-accept a different account. The API's pairing owner identifies
the account owner; it is not permission to change the selected server device.
The first successful account result also pins the paired device's account ID
in durable device metadata; a later different account result is rejected.

The outbound transport remains read-only and PAPER-only. It does not enable
LIVE execution or broker order submission. Backend transport, Windows package
and owner pairing UI are implemented and tested without an actual MT5 device.
This does not claim Windows deployment or Axi-native history verification.

## First installation

Publish the updated app before pairing: the existing production build does not
gain new endpoints from development edits. In System, download the ZIP and
generate the one-time pairing code. Extract every file, then open
`AVVIA_BRIDGE.cmd` on the Windows PC with the DEMO terminal. The code is entered
only into that local hidden prompt, never sent in chat.

The public launcher sources are in `tools/mt5-readonly-bridge`, not in the API
server. `scripts/package-mt5-bridge.py` builds the credential-free ZIP and API
release manifest; `scripts/check-mt5-bridge-release.py` checks their alignment.
All Windows entry points share `Python-Preflight.cmd`: Python 3.12, Windows
64-bit and a loadable MetaTrader5 module are checked before starting a client.
The Python launcher is optional; PATH, PythonCore registry and standard install
locations are also checked. Microsoft Store aliases are never executed.
Missing Python offers an explicit A/N choice to open the official Python
3.12 installer page, not an automatic download or installation. Missing
MetaTrader5 gives one manual command for the selected interpreter instead.
This check does not read/copy pairing data, change Windows protections or
authorize trading, and is independent of installed bridge release identity.

After enrollment, the owner sees the device ID in System. Select that device
once via the server environment (`MT5_BRIDGE_TRANSPORT=outbound`,
`MT5_OUTBOUND_DEVICE_ID=<paired ID>`), then restart/republish as appropriate.
Changing network/IP or restarting Windows does not require another pairing.
The optional `INSTALLA_AVVIO_AUTOMATICO.cmd` creates an interactive task at
Windows sign-in, since MT5 is a desktop program. DPAPI binds the stored token
to that Windows user; moving to another Windows user/device requires explicit
pairing. A paired/polling device is not proof of valid candles or DEMO readiness.