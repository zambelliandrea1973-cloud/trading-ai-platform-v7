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

Tenere separati l'età del tick e il tempo concesso al trasporto outbound.
L'attesa della richiesta in coda al PC non è l'età della quotazione restituita.

**Why:** Un PC in contatto può rispondere correttamente ma perdere una richiesta
perché il timeout comprende anche il tempo precedente alla sua presa in carico.
Usare lo stesso limite per trasporto e tick produce falsi problemi di connessione.

**How to apply:** Migliorare il budget di comunicazione senza cambiare il controllo
sui timestamp originali dei prezzi. Distinguere con errori tipizzati i timeout di
sola lettura dagli invii di ordini incerti; consentire solo recuperi rapidi limitati
delle letture, mantenendo il normale backoff dopo l'esaurimento dei tentativi.
