---
name: MT5 Market Watch readiness
description: A known symbol and authenticated account do not guarantee that the native terminal provides its ticks.
---

An exact broker symbol can exist in the MT5 inventory while its quote is unavailable until it is enabled in Market Watch.

**Why:** On the work PC, the authenticated DEMO account was readable but native BERTO state could not read US500. Enabling US500 with “Mostra Simbolo” allowed reconciliation and the manual PC selection without changing the account or re-pairing.

**How to apply:** Check subscription/readiness of the exact configured symbol before treating a missing quote as a broken pairing or requiring another installation. Preserve price-freshness and historical-coverage checks: an enabled strategy may wait for data and recover automatically, which is distinct from an executed broker order.
