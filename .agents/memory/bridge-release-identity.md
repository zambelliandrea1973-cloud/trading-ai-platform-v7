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
