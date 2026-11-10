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

L'utente autorizza la preparazione di una sperimentazione operativa Axi DEMO
senza attendere il completamento del backtest storico. Prima dell'attivazione
richiede verifica sul terminale reale di conto DEMO, hedging e riempimento
US500/USTECH, isolamento, Risk Brain, deduplicazione e una prova di connessione
e riconciliazione senza ordini. Richiede la registrazione di segnali, ordini,
rifiuti, costi, eseguiti, anomalie e risultati.

**Why:** L'utente ha cambiato esplicitamente l'approccio dalla validazione
storica preventiva alla sperimentazione DEMO con analisi statistica progressiva.

**How to apply:** Il backtest incompleto resta una limitazione economica da
dichiarare, non un divieto permanente di sperimentazione DEMO. Mantenere OFF
fino all'avvio esplicito: l'utente ha confermato la sperimentazione solo DEMO
dopo le verifiche e la lettura locale senza ordini. Questa conferma non
autorizza merge o pubblicazione, che richiedono conferme distinte.
Non ereditare consensi
BERTO, non modificare BERTO e non abilitare LIVE.

ANDREA10 deve essere visibile nella stessa pagina di confronto di tutti i bot,
con la stessa grafica degli altri bot. DEMO e simulazione interna devono poter
funzionare contemporaneamente, non essere modalità alternative; i due portafogli
restano separati, con una sola posizione broker e una sola posizione simulata.
L'utente non sa ricavare commissioni
e slippage e ha chiesto che sia il programma a predisporre la configurazione.

**Why:** L'utente ha corretto esplicitamente la grafica diversa e la scelta
esclusiva tra DEMO e simulazione. Vuole tutti i bot a vista e non dover cercare
né compilare personalmente questi parametri.

**How to apply:** Distinguere sempre DEMO da simulazione interna e non collegare
ANDREA10 ai comandi collettivi BERTO. Le riserve iniziali per la sperimentazione
devono essere dichiarate stime, mai tariffe del conto verificate o limiti garantiti
ai costi reali. Non scambiare il consenso già dato con l'effettivo avvio registrato.

Il modulo Python MetaTrader5 5.0.6231 osservato sul PC Windows non espone
`SYMBOL_FILLING_FOK`. Il bit FOK in `symbol_info().filling_mode` è 1;
`ORDER_FILLING_FOK` è invece un valore dell'enumerazione degli ordini e non
deve essere usato come maschera del simbolo.

**Why:** Una diagnostica locale ha confermato DEMO e hedging, poi si è
interrotta per l'attributo SDK assente, senza inviare ordini.

**How to apply:** Nei controlli diagnostici usare il bit documentato 1 o una
costante con fallback esplicito; un attributo Python assente non dimostra
incompatibilità FOK del conto. Rileggere sempre le capacità native.
