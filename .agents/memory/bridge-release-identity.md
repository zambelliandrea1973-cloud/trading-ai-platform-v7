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

Treat Windows runtime setup separately from the identity of an installed
bridge. A missing `py` command or a Microsoft Store Python alias is not evidence
that the bridge is stale and must not trigger re-pairing or moving credentials
from another PC. Offer runtime remediation one action at a time, with explicit
consent before opening an official installer page.

**Why:** The desktop reported both an unrecognized `py` command and a Store
alias; repeating bridge identification or pairing would not resolve the missing
runtime prerequisite.

**How to apply:** Diagnose the local interpreter first, preserve each PC's
association and leave Windows protections enabled. Keep release identification
and trading authorization as separate checks.

Modern Python Install Manager can expose a working `py.exe` through WindowsApps;
that location alone does not mean it is the unusable Python Store alias.

**Why:** A Windows PC successfully imported MetaTrader5 with Python 3.12 x64
through `py`, while an overly broad WindowsApps exclusion rejected its launcher.

**How to apply:** Distinguish the launcher from `python.exe` Store aliases.
Resolve the installed runtime through the launcher, then validate that real
interpreter's version, architecture and module rather than trusting its location.

Windows bridge updates must use the user's established single-ZIP procedure.
Include all required program files and any opt-in launcher in that ZIP; do not
provide a separate `.cmd` download or invent a manual copy step. Keep pairing and
configuration outside the package, stop the current client before updating,
and guide the user one action at a time.

**Why:** The user reiterated that bridge updates had followed the same procedure
through version 10 and explicitly objected to changing the update workflow.

**How to apply:** Build and verify the complete ZIP before guiding the update.
Preserve the existing pairing, avoid re-enrollment, and do not ask the user to
copy folders or files to an unspecified location.

Every in-place bridge update must automatically create and verify a timestamped
backup of the existing program folder before replacing files. Keep pairing,
configuration, consent and the local intent journal outside the public package.

**Why:** the user requested an automatic installer backup so the previous
program version can be recovered without manual file-copy steps.

**How to apply:** include the verified backup behavior in the single ZIP update
flow, retain backups until the user removes them, and abort before replacement
if backup verification fails.

Batch bridge changes until all trading bots have been corrected, then prepare
one combined Windows bridge update rather than asking for intermediate updates.
Tell the user when that combined update is ready so they can install it; do not
start the installation before that notice.

**Why:** the user wants to update the bridge only once, after the bot fixes are
complete, and explicitly asked to be notified when it is ready to install.

**How to apply:** keep necessary bridge changes staged and verified during bot
work; distribute the combined ZIP only after the bot corrections are complete,
then notify the user before they install it.

Validate the installed program's completeness, not just the ZIP's completeness.
Every public release module must also be copied by the in-place installer.

**Why:** A complete archive can still produce an incomplete installed bridge
when the Windows installer maintains a separate file list.

**How to apply:** Require parity between the canonical release files and the
installer copy list whenever adding modules or optional launchers.

Nel prossimo bridge, numerare in ordine di apertura gli script che l'utente
deve aprire in sequenza.

**Why:** l'utente ha chiesto esplicitamente di rendere chiaro l'ordine degli
script nel prossimo pacchetto.

**How to apply:** Applicare la numerazione alla prossima release, mantenendo
distinti i percorsi di installazione, avvio, diagnostica e consenso operativo;
un consenso DEMO non deve diventare un passaggio obbligatorio dell'aggiornamento.
