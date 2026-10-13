---
name: BERTO quote freshness
description: User-required safety boundary when improving recovery from delayed native quotes.
---

L'utente ha chiesto: “Migliora quello che è possibile senza alzare il limite dei 5 sec”.
Non risolvere i ritardi di BERTO accettando prezzi più vecchi di cinque secondi.

**Why:** Il recupero dei ritardi deve migliorare senza ridurre la protezione sugli
ordini Axi DEMO; l'utente ha esplicitamente escluso l'aumento del limite.

**How to apply:** Ottimizzare acquisizione e recupero dei prezzi. Riprovare le
letture con limiti espliciti, non gli invii di ordini dal risultato incerto.
Se non arriva un tick verificabile entro il limite, non autorizzare nuovi ordini.
