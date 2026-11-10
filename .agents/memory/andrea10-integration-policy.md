---
name: ANDREA10 integration policy
description: User-approved isolation and activation boundaries for the new autonomous bot.
---

ANDREA10 deve essere un bot autonomo distinto da BERTO e dagli altri bot.
Usa esclusivamente il flusso condiviso Axi/MT5 e il controllo di rischio esistente.
Non modificare le strategie degli altri bot per integrarlo.

**Why:** L'utente ha richiesto esplicitamente queste condizioni di integrazione.

**How to apply:** Consegna iniziale OFF, con SIMULAZIONE distinta dall'esecuzione
broker DEMO. Nessun invio DEMO senza conferma. LIVE disabilitato; nessun ordine
LIVE. Nessun merge su main o pubblicazione senza autorizzazione. Non dichiarare
prontezza operativa prima dei test, della riconciliazione e della verifica
dell'isolamento. Monte Carlo non è prova autonoma di redditività.

La specifica iniziale confermata è breakout sulla chiusura H1 oltre il
massimo/minimo delle 20 precedenti già chiuse, con ingresso successivo sul
bid/ask effettivamente disponibile. US500 e Nasdaq cash già mappati, senza
sostituzioni automatiche; rischio massimo 0,25% per operazione subordinato al
Risk Brain e alle specifiche Axi; una sola posizione ANDREA10 complessiva.
Stop sul lato opposto del canale, target 1R, nessun trailing. Parametri da
validare cronologicamente e fuori campione con spread, commissioni e slippage.

**Why:** L'utente ha confermato espressamente questa specifica, mantenendo
OFF e il divieto di ereditare autorizzazioni BERTO.

**How to apply:** Le modifiche future non devono sostituire questi strumenti
o trasformare i test del motore in prova di redditività; cambiare le regole
confermate richiede una nuova decisione esplicita.

La validazione economica deve utilizzare storico reale Axi US500/USTECH con
bid/ask, spread e costi documentati, compreso il finanziamento overnight
quando applicabile. I dati sintetici non dimostrano redditività. Il controllo
delle lacune H1 deve distinguere chiusure Axi programmate da interruzioni del feed.

**Why:** L'utente ha richiesto esplicitamente queste condizioni per la validazione.

**How to apply:** Non ricostruire lo storico ask con uno spread corrente né
presentare metriche economiche come verificate quando manca l'evidenza.
