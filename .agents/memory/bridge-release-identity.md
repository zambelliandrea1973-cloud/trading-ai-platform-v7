---
name: Bridge release identity
description: Why a Windows bridge version label is not enough to prescribe updates.
---

Distinguish publishing the site from updating the Windows client. Old bridge
packages shared a version label despite containing different fixes, so a label
alone cannot establish installed features or justify mandatory downloads.

**Why:** Repeated setup is not an acceptable substitute for identifying the
actual client code, and the Windows association must survive updates.

**How to apply:** Report a public release, canonical code identity and explicit
capabilities. Freeze identity at process start rather than claiming replaced
files are already executing. Project diagnostics only to the device owner;
missing or stale identity is UNKNOWN, not proof an update is required. Keep
local configuration and pairing outside the package. Compatibility does not
authorize trading, and LIVE authorization remains separate.

A release change must not be treated as a change in the timestamp wire
contract. Declare the actual timestamp basis separately and preserve known
legacy compatibility without converting explicitly UTC-native data twice.

**Why:** Adding release identity to unchanged Windows rates made the former
version-specific Axi clock conversion stop applying, despite the wire data
still containing server-wall epochs.

**How to apply:** Exercise both count and UTC-bounded range reads against new
release metadata before distributing a bridge. Changes to metadata, code
identity or version labels alone must not alter native market instants.

Keep process identity freshness separate from terminal/read qualification.
Polling can renew identification but cannot renew an old DEMO or candle proof.

**Why:** MT5 can fail before returning health metadata even while the Windows
client is connected. Treating either signal as the other misstates readiness.

**How to apply:** Identify the running code independently of terminal calls,
use server receipt time for polling identity, preserve legacy health fallback,
and expire terminal evidence on its own clock. A newer terminal failure must
supersede older successful read evidence; neither signal authorizes orders.
