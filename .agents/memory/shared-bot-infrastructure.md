---
name: Shared bot infrastructure
description: User requirements for common connectivity and individual strategy activation, with a preference for a free VPS.
---

MT4 va collegato al PC lavoro, come MT5.

**Why:** L'utente ha richiesto esplicitamente di usare il PC lavoro anche per MT4.

**How to apply:** Guidare l'associazione MT4 sul PC lavoro, mantenendo separato e intatto il collegamento MT5 esistente.

I comandi equivalenti MT4 e MT5 devono essere immediatamente confrontabili, nella stessa posizione: «non devo andare in giro a cercare gli stessi comandi».

**Why:** L'utente ha ribadito che la simmetria include la posizione dei pulsanti, non solo lo stile delle schede.

**How to apply:** Mostrare entrambe le verifiche prima degli elenchi variabili dei PC. Non lasciare che la lunghezza di un elenco sposti un controllo equivalente fuori vista.

Tutti i bot, sia su Axi DEMO sia in simulazione interna, devono usare la stessa logica operativa, gli stessi percorsi e la stessa grafica dell’interfaccia. Anche i bot successivi devono adottare questo modello. Le differenze di terminale e sorgente dati dipendono dalle regole e direttive iniziali del singolo bot.

**Why:** L’utente ha richiesto esplicitamente l’allineamento di tutti i bot attuali e futuri, non aggiustamenti separati per ciascuno.

**How to apply:** Condividere infrastruttura, stati, verifiche, autorizzazioni e convenzioni di interfaccia, senza uniformare le strategie di trading. Conservare separati esecuzione DEMO broker e simulazione interna, relativi ordini, capitali e storici. Non inventare assegnazioni MT4/MT5 mancanti né interpretare la richiesta come autorizzazione ad avviare bot o abilitare LIVE.

DEMO e copia simulata di ogni bot devono ricevere i dati dallo stesso terminale previsto dalle sue direttive.

**Why:** L’utente ha scelto esplicitamente «Stesso terminale (consigliato)» dopo la segnalazione di BERTO10 nativo MT4 ma PAPER su MT5.

**How to apply:** Allineare BERTO10 PAPER a MT4 preservando e distinguendo lo storico precedente. Non convertire posizioni aperte o attribuire retroattivamente a MT4 risultati ottenuti sulla sorgente precedente.

The user stated: “l'infrastruttura per il collegamento dei bot e cinque cervelli deve essere fatta in contemporanea”.

**Why:** The user requires the common connection infrastructure to cover BERTO, Five Brains and future bots together, rather than a BERTO-only foundation extended later.

**How to apply:** Design shared connectivity and lifecycle controls for all strategies from the outset. This does not mean that unfinished strategy engines should be enabled.

«Fai funzionare gli altri Berto secondo le loro regole d'ingaggio sui dati recuperati da Berto collegato già ad Aci in modalità demo...non voglio fare altri bridge». L'utente ha chiarito che si tratta dei dati Axi.

**Why:** L'utente vuole riutilizzare il collegamento Axi DEMO di BERTO 1 e distribuire i dati nella piattaforma, non creare altre connessioni per le simulazioni.

**How to apply:** Riutilizzare lo stesso conto, PC e bridge in sola lettura. Condividere dati di mercato, non segnali, decisioni o trade di BERTO 1. Ogni strategia mantiene le proprie regole; uno strumento o timeframe non disponibile non può essere sostituito con US500 o dati sintetici.

L'utente descrive il funzionamento desiderato come «uno schermo dove passano i
dati in tempo reale e 10 bot che guardano contemporaneamente lo stesso schermo
e se vedono la finestra giusta per comprare eseguono l'acquisto simulato».

**Why:** L'utente vuole acquisizione comune e decisioni indipendenti
contemporanee, non una nuova lettura del bridge per ogni bot.

**How to apply:** Separare l'acquisizione per strumento dalla valutazione delle
strategie. Non presentare la sola riduzione dei timeout o un recupero periodico
dei dati come un flusso continuo in tempo reale già realizzato.

Il flusso comune PAPER può distribuire lo stesso campione nativo già acquisito
a più bot, conservandone sempre gli orari originali. Questo non autorizza una
cache generale delle risposte operative del broker, degli ordini o della riconciliazione.

**Why:** L'utente ha autorizzato esplicitamente «Sì, realizza il flusso comune»:
condividere osservazioni di mercato è distinto dal riutilizzare esiti operativi.

**How to apply:** Mantenere separati acquisizione e consumatori, isolare proprietario,
PC, conto, valuta, contratto e parametri; bloccare nuovi ingressi su tick oltre
cinque secondi. Con il bridge request/response descrivere aggiornamenti a cicli,
non uno streaming di ogni tick. Non riattivare BERTO 1 né richiedere pubblicazione
o aggiornamenti Windows come se fossero già autorizzati.

Una variazione dei parametri di rischio deve sostituire la richiesta precedente
di quel consumatore, senza interrompere altri consumatori che la richiedono ancora.

**Why:** Il rischio può cambiare con l'equity anche durante una posizione aperta;
tenere attivi tutti i vecchi calcoli può congestionare la stessa fonte comune.

**How to apply:** Distinguere l'identità stabile del consumatore dall'identità
del campione parametrico; condividere acquisizioni identiche, non risultati
calcolati per budget diversi.

«I permessi le istruzioni e i collegamenti che utilizza ad esempio berto 7 per fare le sue simulazioni deve poterle avere anche 5 cervelli». Le differenze sono le regole d'ingaggio proprie di Five Brains e la possibilità di imparare dalle regole e dalle performance degli altri BERTO.

**Why:** L'utente ha corretto la richiesta di configurare permessi e collegamenti separati per Five Brains; vuole lo stesso percorso delle simulazioni BERTO già in uso.

**How to apply:** Il motore PAPER Five Brains deve condividere autorizzazione di simulazione, sorgente del conto/PC e ciclo continuo dei BERTO, non dipendere dai permessi del vecchio valutatore manuale o da un'associazione/pianificazione separata. Conservare regole e storico propri, senza copiare segnali BERTO o abilitare ordini Axi/LIVE.

Le simulazioni interne devono ricevere contemporaneamente i dati reali Axi
senza dipendere dal percorso di invio degli ordini DEMO. Non equiparare un
passaggio del bot in WAIT_DATA a un ciclo riuscito su dati freschi.

**Why:** L'utente ha ribadito che vuole tutti i BERTO e bot contemporaneamente
sui dati Axi e che, essendo simulazioni interne, non devono trasmettere ordini
DEMO. La verifica sul pubblicato ha mostrato il PC online ma aggiornamenti dei
singoli canali ogni decine di secondi: il collo di bottiglia era l'acquisizione
tramite coda, non la rapidità di valutazione dei bot.

**How to apply:** Separare la pubblicazione continua dei campioni dalla coda dei
comandi nativi. Condividere acquisizione e storico, non decisioni o portafogli.
Misurare l'età originale dei campioni effettivamente consumati da tutti i bot,
non soltanto il contatto del PC o il timestamp dell'ultimo tentativo.
Non descrivere la continuità sul PC come verificata sulla sola base dei test
locali. BERTO 1 nativo mantiene la sua autorizzazione DEMO già concordata.

La verifica del flusso comune deve attraversare anche l'ingresso HTTP reale.
Heartbeat freschi, letture manuali riuscite e risposte positive a pubblicazioni
vuote di scoperta dei canali non provano che i campioni siano stati accettati.

**Why:** Sul PC operativo il bridge era aggiornato e leggeva correttamente MT5,
ma i pacchetti con storico venivano respinti dal limite del parser prima di
raggiungere il gestore del flusso; il recupero lento mascherava il guasto.

**How to apply:** Provare il massimo batch UTF-8 del produttore attraverso i
parser effettivamente montati dall'applicazione, mantenendo autenticazione e
limiti sugli altri endpoint. Sul pubblicato verificare campioni non vuoti
accettati e realmente consumati, con i loro timestamp originali.

Give native operational bridge requests priority over internal simulation inventory/market-data reads on the shared PC.

**Why:** Background simulation load can leave health and native-state requests queued until they expire, even when completed terminal checks are fast. A delayed PAPER refresh is preferable to delaying native safety checks.

**How to apply:** Keep FIFO within each priority class and preserve original expiry, ownership and atomic claim protections. Background work uses remaining capacity and must report missing data honestly. Priority does not authorize orders, extend quote freshness, or allow resubmission of uncertain trades.

The shared connection must support both the desktop and the laptop, rather than requiring the user to abandon one installation.

**Why:** The user stated: “vorrei che il programma supportasse entrambi i pc sia per berto che 5 cervelli e i futuri bot da installare in futuro perche vorrei avere accesso sia a casa che al lavoro”.

**How to apply:** Scope multi-device support as common infrastructure for BERTO, Five Brains and future bots. Distinguish remote viewing from execution-device selection; do not interpret this requirement alone as authorization for simultaneous execution against the same account or automatic trading failover.

Keep both PCs associated, with a manual execution-PC choice from the platform; do not implement automatic failover.

**Why:** The user chose “Scelta manuale dalla piattaforma (consigliato)” rather than automatic failover, for home/work access.

**How to apply:** One execution PC per account. Selection must not enable any strategy or authorize LIVE. Require confirmed pause and broker reconciliation before switching; do not silently migrate open positions or unresolved commands. Future native bot engines must participate in these same handoff protections before being enabled; shared connectivity alone is not permission to trade.

Use recognizable PC names as the primary identity, requested during association. Technical alphanumeric IDs belong in secondary details. The selected master and the manual switch must be immediately understandable.

**Why:** The user requested “una interfaccia più leggibile ... non codici alfanumerici e basta” and names such as “pc casa pc lavoro... portatile”, knowing which master trades and being able to switch when needed.

**How to apply:** Preserve names across restarts and allow existing devices to be renamed without re-pairing. Do not guess home/work labels for unnamed devices. Clearly distinguish selected master, online connection, strategy authorization and actual trading activity.

The user suggested: “Eventualmente si dà l'accesso con un pulsante switch ai programmi singolarmente man mano che vengono sviluppati e inseriti nel programma di confronto strategie”.

**Why:** The user wants individual activation as programs are developed and added to the strategy comparison.

**How to apply:** Account for per-strategy controls in the comparison interface, distinguishing authorization, runtime state and actual broker execution. LIVE authorization remains separate and belongs in Preferenze as already requested.

The user stated: “Vorrei usare una vps gratuita se possibile”.

**Why:** The user prefers a free VPS where feasible.

**How to apply:** Verify actual Windows and bridge compatibility, expiry, eligibility and ancillary charges before recommending a free offer. Do not treat a trial or broker subsidy as unconditional permanent free hosting.

For continuous local operation, prefer preparing the desktop rather than relying on the laptop. The desktop must remain locked when the user is away.

**Why:** The user stated: “il fisso al lavoro posso lasciarlo in stanby sempre ...il portatile no”, then clarified: “no posso al massimo tenerlo bloccato quando non presidio la scrivania”.

**How to apply:** Explain that locking the Windows session and turning off the screen are compatible with the bridge; suspension and signing out are not. Keep the desktop awake, online and running MT5 and the bridge without requiring an unlocked unattended session.

The user wants the bridge to open automatically when opening VECTOR / AI, not when opening MetaTrader.

**Why:** After asking to remove repeated manual bridge starts, the user explicitly clarified “VECTOR / AI”.

**How to apply:** Provide a per-PC Windows app launcher, distinct from the optional Windows-logon startup. Preserve existing local pairing and manual PC selection. Connection startup must not create new DEMO/LIVE trading authorization or kill a bridge handling already-authorized operations.

Le nuove strategie basate sulle guide BERTO devono essere varianti di BERTO, con regole d'ingaggio leggermente diverse per verificarne la bontà rispetto a BERTO principale. L'utente ha chiesto di chiamare la prima nuova variante “Variante 2”, per poterne aggiungere altre da mettere a confronto anche in futuro. Ha chiarito: “deve essere diverso da quello attualmente usato da Berto per avere un confronto di risultati tra le strategie”.

**Why:** L'utente vuole confrontare varianti della stessa strategia, non presentarle come cervelli indipendenti.

**How to apply:** Mantenere BERTO principale distinto e usare “Variante 2” per questa nuova variante. Prevedere successive varianti numerate nel confronto; non sostituire le regole del principale con quelle della variante.

An acknowledged bridge history version identifies the PC's exact history snapshot, not whichever bars another feed writer most recently stored.

**Why:** The shared broadcast and command-queue fallback can both update the same channel. Losing that acknowledgment causes valid PC deltas to be rejected; reusing the version with different fallback bars silently associates the wrong history.

**How to apply:** Preserve the acknowledged snapshot separately when fallback bars change, keep updates under the channel row lock, and apply each PC delta only to its exact acknowledged history. Never solve this by retaining a version label over substituted bars or refreshing source clocks.
