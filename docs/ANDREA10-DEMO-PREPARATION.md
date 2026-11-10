# ANDREA10 — preparazione della sperimentazione DEMO

Data: 10 novembre 2026. Bridge 1.7.6 installato dall'utente con autorizzazione
separata; nessuna attivazione ANDREA10, pubblicazione, merge GitHub o invio
ordini effettuato durante queste verifiche.

## Ambito autorizzato

L'utente vuole preparare una sperimentazione Axi DEMO senza attendere il
completamento del backtest. Non è una validazione di redditività.
La conferma finale per la sperimentazione DEMO è stata ricevuta dopo la prova
di connessione e riconciliazione senza ordini. L'avvio resta esplicito;
pubblicazione e consenso locale sono passaggi separati. LIVE resta disabilitato.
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

- ANDREA10: 26 test TypeScript e 13 test Python superati.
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
- Gate sperimentale DEMO sbloccato nello sviluppo dopo la conferma finale:
  nessun avvio su GET o riavvio del server e nessun run attivo creato.
  La redditività storica resta non verificata.
- Corretto il comando della schermata DEMO: ora trasmette commissione e
  slippage espliciti come richiesto dal server. Nessuno zero implicito da
  campi vuoti; OFF non richiede il modello costi.

Gli eventi sono conservati nel database per l'analisi successiva; non è stata
aggiunta una schermata di esportazione eventi. Commissioni/swap/fee realizzati
derivano dai deal broker. Commissione/slippage configurati sono stime: lo
scostamento fra prezzo richiesto ed eseguito può essere analizzato collegando
intento, ricevuta e riconciliazione. Non inventare prezzi d'eseguito mancanti.

## Avvio semplificato e confronto

L'utente ha chiesto di non dover ricavare o compilare personalmente i costi.
La schermata propone quindi un modello iniziale esplicito di sperimentazione:
riserva commissioni **5 unità della valuta del conto per lotto e lato** e
slippage **2 punti indice per lato**. Sono ipotesi di riserva scelte per il
dimensionamento, non tariffe del conto verificate, dati storici o garanzie
sui costi effettivi. Non modificano il rischio massimo dello 0,25%, i controlli
del bridge o il modello conservato per una posizione aperta.

La documentazione Axi consultata distingue commissioni per tipologia di conto
e finanziamento overnight; da una pagina pubblica non si può attribuire con
certezza una tariffa al conto DEMO specifico. Non si assume quindi una
commissione nulla per sbloccare l'interfaccia:
- https://www.axi.com/int/fees-and-charges
- https://help.axi.com/en-US/axiv2--axicorp-prod/article/fwmtid2J-fee-charges-on-indices-trading

Lo spread continua a derivare dal bid/ask; le commissioni, swap e fee effettive
dei risultati DEMO derivano dai deal MT5. Il finanziamento resta soggetto ai
controlli nativi già previsti. I valori iniziali sono modificabili, ma campi
vuoti/invalidi non autorizzano un comando. Il comando “Avvia DEMO” accompagna
alla conferma, non invia un ordine senza di essa.

ANDREA10 dispone di due canali concorrenti e indipendenti:
- `/andrea10`: controllo e risultati DEMO sul conto Axi;
- Laboratorio: portafoglio PAPER con avvio/pausa dedicati, stessa struttura
  grafica e componenti metriche degli altri bot.

I due canali condividono il motore di strategia e il feed Axi, non le posizioni,
i lease, il capitale o i risultati. Una sola posizione broker e una sola
posizione simulata; fermare uno non ferma l'altro. Il canale PAPER rifiuta
DEMO sia nella route sia nel servizio e non può eseguire dispatch nativo.
Nessuna attivazione su lettura, aggiornamento o pubblicazione. Nessuna
eredità dai comandi collettivi BERTO. Gli eventuali vecchi record nel canale
originario sono conservati, non convertiti né cancellati.

Il confronto mostra P&L, percentuale, P&L aperto, rischio iniziale a stop,
equity, capitale e chiusure PAPER. Margine non misurato resta indisponibile.
Il mark aperto include bid/ask eseguibile, riserve commissioni/slippage e
finanziamento; mark ed equity aperta sono nascosti quando scaduti o in attesa
dati. I risultati DEMO non sono mai presentati come esiti PAPER.

A parità di evidenza H1 e parametri il segnale del motore è lo stesso.
Non si garantiscono ingressi o profitti uguali: esecuzione, capitale, stato
del portafoglio, vincoli di rischio e costi effettivi possono differire.

Validazione tecnica: typecheck librerie, frontend e API; 27 test motore,
validazione e route; 31 test PostgreSQL e regressioni BERTO selezionate.
Fixture DB isolate con rollback, nessun comando al broker. Il vincolo
una-posizione è verificato separatamente per i due portafogli.

## Pacchetto e passaggi ancora soggetti ad approvazione

Il pacchetto completo 1.7.6 contiene modulo, consenso e launcher ANDREA10.
L'utente ha autorizzato l'aggiornamento locale e una breve interruzione del
feed nonostante due posizioni PAPER aperte, senza chiuderle. Prima dello stop,
la lettura Axi riportava zero posizioni e ordini nativi, nessun invio BERTO in
attesa. Nessuna modifica al codice Windows in questo passaggio.

Verificata l'identità del processo 1.7.6 in contatto: build corrispondente al
pacchetto, capacità ANDREA10 dichiarata, conto DEMO collegato. La successiva
lettura locale dedicata, mostrata nello screenshot dell'utente alle
16:04:10 UTC, riporta zero posizioni, ordini pendenti e deal ANDREA10.
Questo prova la lettura/reconciliazione vuota, non un eseguito reale.

L'aggiornamento ordinario non crea consenso ANDREA10 e non avvia il bot.
Resta da completare esplicitamente il consenso locale dedicato e ottenere
l'autorizzazione separata alla pubblicazione. Solo dopo l'avvio confermato,
con costi espliciti, saranno possibili ordini DEMO subordinati ai controlli.
Nessun risultato economico fuori campione è stato prodotto.
