---
name: Numbered BERTO internal comparison
description: Owner-approved boundary between actual BERTO DEMO execution, internal guide simulations, and later LIVE decisions.
---

BERTO principale resta operativo su Axi DEMO. I metodi numerati BERTO 2, 3, ecc. hanno simulazioni interne separate; BERTO 3 ha inoltre un profilo DEMO DAX MT5 distinto, senza confondere i risultati PAPER con quelli del broker.

BERTO 1 mantiene l'esecuzione Axi DEMO MT5 e BERTO 10 quella Axi DEMO MT4. Le simulazioni numerate mantengono ledger e risultati indipendenti. Eccezione approvata: BERTO 3 può inviare ordini DEMO nativi DAX da MT5, senza sostituire BERTO 1.

Tra i BERTO, i canali nativi sono BERTO 1 su MT5, BERTO 10 su MT4 e il distinto BERTO 3 DAX DEMO su MT5. Gli altri metodi PAPER mantengono esecuzione virtuale; i bridge distinguono i canali nativi.

**Why:** L'utente ha precisato che soltanto BERTO DEMO Axi deve riconnettersi; gli altri BERTO seguono i dati forniti da quello.

**How to apply:** Stimare e diagnosticare il recupero del bridge in base al solo BERTO 1. Verificare poi che il feed condiviso torni disponibile ai metodi interni; non attribuire loro timeout nativi o richiedere bridge separati.

**Why:** L'utente ha scelto esplicitamente di mantenere gli ordini DEMO di BERTO 1, distinguendoli dalle simulazioni 2–8.

**How to apply:** Non descrivere BERTO 1 come feed-only né BERTO 2–8 come ordini broker. Evidenziare che DEMO non è LIVE e che il confronto misura strategie interne rispetto alla possibile selezione futura di una logica vincente.

L'utente richiede dati identici «distribuiti o accessibili contemporaneamente da tutti i berto»: ogni metodo simula il proprio ingresso nella sua finestra, segue le proprie regole di uscita e confronta la performance del movimento concluso.

Ha ribadito: «tutti i berto dovrebbero avere la stessa capacità e sentiero di accesso uguale ... sono solo le sue regole interne d'ingaggio che variano ma l'accesso ai dati deve essere identico per tutti». Chiede di copiare una sola volta i dati già ricevuti da BERTO DEMO e redistribuirli ai simulatori; considera accettabile un ritardo di un secondo nelle simulazioni.

**Why:** L'utente ha ribadito che la condivisione riguarda i dati ricevuti, mentre ogni BERTO è indipendente nelle proprie regole e nei risultati.

**How to apply:** Non confondere un feed condiviso con la copia delle operazioni di BERTO DEMO; il confronto riguarda le decisioni autonome dei metodi. Il percorso di accesso non deve dipendere dalla strategia. Riutilizzare dati già acquisiti senza modificarne i timestamp; il ritardo accettato nelle simulazioni non autorizza modifiche all'esecuzione nativa.

**Why:** L'utente ha scelto esplicitamente «Sì, nuove strategie in simulazione interna» dopo aver proposto di riutilizzare i dati ricevuti da BERTO principale.

**How to apply:** Non richiedere conti DEMO distinti per queste simulazioni e non trasformarne l'avvio in autorizzazione a inviare ordini Axi. Distinguere sempre esecuzioni broker e risultati ipotetici; strumenti diversi richiedono i propri prezzi e storici. Conservare le regole e il rischio specifico di ciascuna guida, con capitale e storico indipendenti.

L'utente ha precisato: «Quando si rivelerà il Berto più performante potremo collegarlo ad axi in live in un secondo tempo».

**Why:** Il confronto serve a decidere una successiva eventuale attivazione reale, non a concedere subito il consenso LIVE.

**How to apply:** Nessuna promozione automatica a LIVE e nessuna conclusione che una simulazione dimostri eseguibilità o profitto futuro. Ogni successiva attivazione LIVE richiede una scelta esplicita dell'utente.

L'utente si aspetta tutti i BERTO in un'unica griglia, con indicazione se sono in trading, numero di trade al mese e performance di ciascuno in denaro e percentuale.

**Why:** Ha descritto esplicitamente questo come il confronto che vuole vedere; totali cumulativi e una scheda separata per BERTO 1 non soddisfano da soli questa aspettativa.

**How to apply:** Nelle anteprime e nell'eventuale implementazione distinguere mese selezionato da totale storico e risultati reali DEMO da simulazioni interne. Non presentare dati illustrativi come risultati effettivi.

L'utente ha ribadito: «Io non vedo affiancati i Berto con le loro prestazioni a confronto...ho un sacco di indicazioni di come funzionano ma non ho controlli né visualizzazioni di prestazioni in tempo reale».

**Why:** Le spiegazioni operative non sostituiscono il confronto visibile e i comandi richiesti.

**How to apply:** Dare priorità al confronto e ai controlli del Laboratorio, anche sul telefono; tenere le spiegazioni secondarie richiudibili. Distinguere aggiornamento della pagina da freschezza dei dati di mercato e non dichiarare visibili sul pubblicato modifiche ancora solo in sviluppo.

Nel confronto, «attivo significa che ha eseguito un acquisto ed è in attesa di vendere alla giusta occasione in base ai parametri assegnati ad ogni berto».

**Why:** L'utente ha corretto esplicitamente l'uso di “Attivo” per una simulazione soltanto accesa.

**How to apply:** Mostrare “Attivo” quando esiste una posizione aperta, “In attesa di segnale” quando è acceso senza posizioni e “In pausa” se sospeso e senza posizioni. Una pausa non rende inattiva una posizione ancora gestita. Le simulazioni usano i dati recuperati dal bridge collegato ad Axi DEMO, mantenendo regole indipendenti.

L'utente desidera aggiornamenti ogni minuto e una curva P&L verde sopra zero e rossa sotto zero dalla reale entrata della posizione alla sua chiusura.

**Why:** Una posizione ancora aperta ha un risultato flottante che non compare nel solo profitto delle operazioni chiuse; l'utente vuole seguire la posizione mentre il mercato si muove.

**How to apply:** Campionare i prezzi verificati del bridge senza superare i limiti di freschezza, conservare la curva anche dopo la chiusura e separare il profitto flottante dal realizzato. In assenza di dati non inventare un percorso.

“Una volta assegnato il budget in modo equivalente per ogni agente il budget non può essere alimentato se non su mia autorizzazione.”

**Why:** L'utente ha richiesto esplicitamente l'autorizzazione personale per qualsiasi reintegro.

**How to apply:** Non reintegrare automaticamente i budget virtuali in caso di perdite, pause o nuovi avvii. Non trattare depositi esterni, differenze di saldo o esempi del mockup come autorizzazioni al reintegro; mantenere distinti risultati di trading e movimenti di capitale.

“Il budget iniziale aumenterà o diminuirà in base ai risultati ottenuti dai trade effettuati sia che sia in demo Axi o virtuale su dati reali Axi.”

**Why:** L'utente ha chiarito che il divieto di reintegro riguarda capitale aggiunto dall'esterno, non utili e perdite dei trade.

**How to apply:** Conservare il capitale di partenza come riferimento e far evolvere saldo/equity con i risultati netti. Non confondere budget senza reintegri con capitale immutabile, né ripristinare il valore iniziale dopo perdite o riavvii.

L'utente ha autorizzato l'avvio delle nuove simulazioni sui dati raccolti da BERTO Axi DEMO. Per il nativo ha precisato: «Fa niente lascia il budget già assegnato a lui». Dopo aver verificato il suo capitale di riferimento di €5.000, ha sostituito la precedente scelta di €1.000 per i nuovi metodi con: «Allora adeguo tutti gli altri Berto a 5000€».

**Why:** L'utente vuole allineare il capitale iniziale delle nuove simulazioni a quello del BERTO principale, lasciando quest'ultimo invariato.

**How to apply:** Lasciare invariato il budget del BERTO 1 nativo, senza fermarlo per questa modifica. Usare €5.000 iniziali per ciascuna simulazione BERTO 2–8, non più €1.000. L'avvio delle simulazioni su dati reali Axi è autorizzato; questo non autorizza il LIVE, versamenti/prelievi Axi o reintegri successivi. Non dichiarare configurazione o avvio eseguiti senza conferma del sito pubblicato e non riscrivere lo storico di portafogli già avviati.

Per BERTO 6 l'utente ha scelto **USTECH — Nasdaq 100 cash**, non NAS100.fs derivato dai futures.

**Why:** L'utente ha selezionato esplicitamente il contratto cash dopo aver visto entrambe le alternative esposte da MT5.

**How to apply:** Usare prezzi, specifiche e storico nativi di USTECH per questa simulazione. Non sostituirlo con NAS100.fs e non cambiare capitale, storico o regole per completare la mappatura.

Per il profilo DEMO BERTO 3, l'utente ha approvato le regole DAX della guida su Axi DEMO MT5, lasciando BERTO 1 invariato. I due possono condividere lo stesso PC e conto solo con simboli broker esatti e distinti; il profilo DAX resta spento finché l'utente non lo avvia esplicitamente. BERTO 3 PAPER e DEMO mantengono identità e risultati separati; LIVE resta escluso.

**Why:** Il profilo DAX è un'eccezione esplicitamente approvata alla precedente politica di soli ordini nativi BERTO 1.

**How to apply:** Non trasferire ordini, configurazione, ledger o P&L fra BERTO 1 e BERTO 3. Verificare l'esatto simbolo broker DAX prima dell'avvio e rifiutare la condivisione se coincide con US500.
