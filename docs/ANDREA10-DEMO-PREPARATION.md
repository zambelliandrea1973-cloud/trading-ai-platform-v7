# ANDREA10 — preparazione della sperimentazione DEMO

Data: 10 novembre 2026. Nessuna attivazione, installazione, pubblicazione,
merge GitHub o invio ordini effettuato durante queste verifiche.

## Ambito autorizzato

L'utente vuole preparare una sperimentazione Axi DEMO senza attendere il
completamento del backtest. Non è una validazione di redditività.
Resta necessaria una conferma finale distinta per l'attivazione, dopo la prova
di connessione e riconciliazione senza ordini. LIVE resta disabilitato.
Rischio iniziale massimo stimato 0,25%, una posizione ANDREA10 complessiva.
BERTO non viene modificato e il suo consenso non autorizza ANDREA10.

## Evidenza sul terminale reale

Due diagnostiche eseguite dall'utente sul proprio Windows, mostrate in screenshot:

| Requisito | Risultato osservato |
|---|---|
| Python / SDK già disponibili | Python 3.12.10 x64, MetaTrader5 5.0.6231 |
| Conto uguale all'associazione locale | True |
| Conto DEMO | True |
| Conto hedging | True |
| Trading / expert consentiti dal conto | True / True |
| Trading automatico consentito dal terminale | True |
| US500 FOK | Bit 1 presente; filling_mode 3 |
| USTECH FOK | Bit 1 presente; filling_mode 3 |
| Execution mode dei due simboli | 2 (market execution) |
| Trade mode dei due simboli | 4 (full trading) |
| Lotto minimo / passo dei due simboli | 0,1 / 0,1 |
| Identità DEMO invariata al termine | True |

La prima diagnostica si era fermata perché l'SDK non espone
`SYMBOL_FILLING_FOK`; la seconda ha usato il bit documentato 1.
`ORDER_FILLING_FOK` non è una maschera alternativa. Nessuna delle due
diagnostiche invoca `order_send`, `order_check`, login o consenso operativo.
Questi sono riscontri mostrati dall'utente, non un certificato indipendente
di esecuzione broker e non una prova di accettazione ordini.

La lettura di produzione alle 15:49:03 UTC riportava zero posizioni.
Il bridge in contatto alle 15:49:49 UTC era ancora 1.7.5.
Sono istantanee, non garanzie sulla situazione al momento dell'installazione:
prima di interrompere il bridge ricontrollare l'esposizione.

## Controlli tecnici completati

- ANDREA10: 25 test TypeScript e 13 test Python superati.
- BERTO: 73 test TypeScript e 26 test Python superati, senza modifiche al bot.
- Trasporto/installazione: 36 test superati, 1 test PostgreSQL opzionale saltato.
- Typecheck librerie e API superati; identità sorgente/ZIP/API del bridge coerente.
- Database di sviluppo: nessun run ANDREA10, nessun run attivo.
- Test PostgreSQL con rollback: deduplica persistente, unica posizione tra
  strumenti/modalità, eventi conservati senza sovrascrivere il segnale.
- I test che simulano eseguiti usano esclusivamente un terminale fittizio.
  Nessun ordine reale è necessario né è stato inviato per questi test.

Il Risk Brain account-wide esistente è riutilizzato per rischio per trade,
perdita giornaliera, esposizione e numero di posizioni. La prova nativa
include rischio al vero stop, margine e specifiche del contratto.
Il terminale ricontrolla i limiti, DEMO, hedging e assenza di esposizione
incompatibile prima dell'invio. Non è una prova ancora eseguita end-to-end
sul terminale reale aggiornato.

## Modifiche di questa preparazione

- Registro applicativo dedicato `andrea10_events`, separato dai ledger BERTO.
- Eventi con data di osservazione e registrazione, conto/modalità e correlazione:
  segnali, quotazione/contratto/costi all'osservazione, controlli di rischio,
  intenti, ricevute/rifiuti, esiti incerti, riconciliazione con deal/costi,
  risultati PAPER e anomalie.
- Segnali identici deduplicati; esiti distinti aggiunti, non sovrascritti.
  Snapshot nativi invariati non vengono duplicati.
- Registrazione degli intenti insieme al ledger prima dell'invio.
  Un audit fallito non autorizza nuovi ordini; un esito di trasporto incerto
  richiede riconciliazione, mai un reinvio automatico.
- Persistenza di sviluppo aggiornata; nessuna modifica al database produzione.
- Il blocco DEMO server-side rimane chiuso. Il messaggio distingue ora
  l'autorizzazione sperimentale dalla redditività storica non verificata.

Gli eventi sono conservati nel database per l'analisi successiva; non è stata
aggiunta una schermata di esportazione eventi. Commissioni/swap/fee realizzati
derivano dai deal broker. Commissione/slippage configurati sono stime: lo
scostamento fra prezzo richiesto ed eseguito può essere analizzato collegando
intento, ricevuta e riconciliazione. Non inventare prezzi d'eseguito mancanti.

## Pacchetto e passaggi ancora soggetti ad approvazione

Il pacchetto completo 1.7.6, già preparato nello sviluppo, contiene modulo,
consenso e launcher ANDREA10. Nessuna modifica al codice Windows in questo
passaggio. L'installatore crea/verifica un backup del programma esistente e
preserva associazione e configurazione private. L'aggiornamento ordinario
non crea il consenso ANDREA10 e non avvia il bot.

1. Ottenere conferma esplicita all'aggiornamento locale e concordare la breve
   interruzione del bridge condiviso, ricontrollando prima l'esposizione.
2. Distribuire un solo ZIP completo dallo sviluppo, non scaricare per errore
   la vecchia copia dal sito pubblicato. Nessun aggiornamento automatico.
3. Dopo l'installazione autorizzata, verificare identità del processo e stato
   ANDREA10 in sola lettura: posizioni, ordini e storico nativi dedicati.
4. Preparare il consenso locale dedicato senza eseguirlo implicitamente;
   pubblicazione e consenso operativo richiedono le rispettive conferme.
5. Presentare l'esito end-to-end e richiedere la conferma finale DEMO.

Non dichiarare il bot pronto o autorizzato finché queste verifiche mancano.
Non rimuovere automaticamente il gate DEMO sulla base dei soli test o dei
flag FOK/hedging. Nessun risultato economico fuori campione è stato prodotto.
