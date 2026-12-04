---
name: MT4 local protocol validation
description: Windows file exchange must be verified at byte level, separately from MT4 runtime acceptance.
---

Treat the Python-to-MQL file exchange as a byte protocol, not platform-native text. Test Windows newline translation explicitly even when checks run on Linux.

**Why:** Linux-only round-trip tests can pass while Windows translates preformatted CRLF to CRCRLF. A successful terminal heartbeat does not prove request processing.

**How to apply:** Verify exact wire bytes and request/response behavior independently. Do not claim that Python tests prove the EA compiles or runs on Windows. AutoTrading permissions are separate from read-only event processing; do not enable trading to diagnose a file exchange failure.

Prefer existing, sanitized native command results when separating transport failures from server-side verification failures.

**Why:** Polls returning HTTP 200 were inconclusive, whereas stored results proved that native candles and quotes had reached the server despite an unverified UI.

**How to apply:** Inspect only read-only endpoint outcomes, candle counts and original timestamps. Do not expose account identifiers or raw payloads, or issue new bridge commands just to reproduce evidence already retained.
