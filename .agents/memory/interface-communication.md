---
name: Comunicazione dell’interfaccia
description: Richiesta dell’utente di una comunicazione coerente con spiegazioni apribili da pulsanti Info.
---

Se il DEMO è già autorizzato, un'attesa dati o un timeout non deve proporre una nuova autorizzazione né far credere che sia stato disattivato.

**Why:** L'utente ha contestato il pulsante «Riattiva DEMO» e la nuova conferma mentre BERTO 1 era ancora abilitato: «se non devo dare ulteriori autorizzazioni il programma non dovrebbe propormelo».

**How to apply:** Distinguere ripristino automatico del collegamento e vero avvio dopo disattivazione. Conservare la conferma per un vero avvio e non aggirare le verifiche sui dati o sul broker.

«Creare una comunicazione coerente» e racchiudere tutte le indicazioni di spiegazione in un pulsante Info apribile cliccandoci sopra, per rendere più pulita e comprensibile l’interfaccia.

**Why:** L’utente ha richiesto questa impostazione dopo aver visto sul cellulare messaggi di simulazione e broker non connesso insieme all’esecuzione nativa BERTO DEMO attiva.

**How to apply:** Nelle revisioni dell’interfaccia distinguere lo stato operativo dalle spiegazioni; rendere queste ultime consultabili su richiesta tramite Info, senza confondere simulazione interna ed esecuzione DEMO Axi.

Prima dell'apertura USA, descrivere esplicitamente l'attesa della sessione giornaliera e della prima candela M1, non un generico “piano mancante” in rosso.

**Why:** L'utente ha chiesto questa correzione perché il messaggio sul piano sembrava indicare una configurazione mancante.

**How to apply:** Usare un avviso di attesa per sessione non aperta e prima M1 ancora da verificare; distinguere la sessione USA dalla piattaforma MT5. Non trasformare errori reali di dati o collegamento in normali attese.

Nelle schede BERTO distinguere lo stato operativo del metodo dall'orario standard del mercato: la card comunica lo stato del BERTO, il badge separato comunica se il mercato è aperto.

**Why:** L'utente ha segnalato che “In attesa della sessione” con mercato aperto è contraddittorio e ha chiesto una legenda con diciture e colori coerenti.

**How to apply:** Verde = ciclo recente con dati verificati, in monitoraggio o con posizione aperta; arancione = attesa di dati/sessione/finestra, ordine pendente, ciclo scaduto, esposizione in pausa o problema gestito con recupero automatico; rosso = solo problema grave che richiede l'intervento dell'utente; grigio = non avviato o in pausa senza posizioni. Con mercato aperto ma fascia oraria d’ingresso impostata non attiva, mostrare «Finestra di ingresso orario impostato BOT non attiva»; con mercato chiuso, mostrare l'attesa della prossima sessione. Non mostrare verde per dati vecchi o errori; spiegare i colori in Info.

Nel riepilogo attività, non aggiungere l’etichetta di simulazione all’attività del bot. Mostrare sempre lo stato del mercato separatamente dallo stato della posizione: una posizione aperta resta “Posizione aperta” anche a mercato chiuso.

**Why:** L’utente ha precisato che in questa vista i bot sono già tutti in simulazione e ha approvato la distinzione tra mercato chiuso e posizione aperta.

**How to apply:** Non appesantire le etichette di stato con PAPER/simulazione; tenere il badge di mercato distinto e non sostituire lo stato della posizione con “In attesa della sessione”.

Le diciture di riferimento fornite dall’utente sono canoniche: «Attivo, in attesa dati Axi DEMO», «Attivo, in attesa del segnale per ingresso», «Attivo, posizione aperta» e «In attesa apertura sessione». Non riformularle né sostituirle; aggiungere una nuova dicitura solo per uno stato che non è già coperto.

**Why:** L’utente ha precisato che aveva già dato frasi chiare e che eventuali nuovi stati andavano aggiunti, non usati per rimpiazzarle.

**How to apply:** Prima di cambiare testi di stato, confrontarli con queste diciture e con il suo schema. A mercato chiuso, mantenere «Posizione aperta» se c’è un trade e mostrare il mercato chiuso separatamente.

«Le regole devono essere accessibili su richiesta clikkando su un pulsante...averle tutte a vista sono solo distrazione».

**Why:** L'utente ha ribadito che le regole a vista distraggono dal confronto e dai controlli.

**How to apply:** Le regole e i loro riepiloghi devono essere nascosti inizialmente, non visualizzati automaticamente nella pagina. L'utente ha proposto di raccoglierli nella posizione attuale sotto un pulsante «?» o lente; mantenere un nome accessibile che identifichi le regole.

La simulazione del programma deve stare in una pagina separata e identificata, non confondibile con DEMO Axi. La pagina Axi deve mantenere DEMO e la futura scelta LIVE nello stesso posto e con lo stesso layout.

**Why:** L’utente ha richiesto esplicitamente la separazione della simulazione e un passaggio rapido nello stesso posto quando sarà verificata l’efficacia della logica.

**How to apply:** Tenere separati registri simulati e risultati del broker. Preparare la scelta DEMO/LIVE senza far credere che LIVE sia già disponibile; preservare la distinta verifica e autorizzazione all’esecuzione reale.

La Panoramica delle performance deve collegarsi agli eventi reali del conto DEMO o ai registri delle simulazioni BERTO. Se una fonte non è disponibile, non mostrare valori d'esempio come risultati operativi: dichiarare il dato non disponibile o rimuovere la metrica. Non mescolare capitale simulato, saldo del conto, equity e P&L.

**Why:** L'utente ha esplicitamente detto che una panoramica scollegata dagli eventi simulati o reali non ha senso e che i valori devono essere collegati a una fonte oppure eliminati.

**How to apply:** Etichettare ogni dato con fonte e ambiente; separare Axi DEMO da BERTO 2–8 interni. Se saldo o P&L aperto non sono forniti da una fonte verificabile, non stimarli né sostituirli con dati mock.

Le schede del confronto non devono cambiare dimensione quando cambiano scritte o stato; le diciture corrispondenti devono rimanere allineate, inclusi i badge di mercato. L'utente non vuole barre di scorrimento interne: «amplia la finestra per contenere tutte le informazioni richieste in precedenza». I dati aggiuntivi di BERTO 1, 5 Brains e Andrea9 devono comparire nella vista «Dettaglio», non in un pulsante separato.

**Why:** L'utente ha ribadito che i cambiamenti di dimensione e gli allineamenti incoerenti rendono difficile confrontare i bot.

**How to apply:** Riservare spazio stabile ai contenuti variabili, ampliare le schede quanto serve a mostrare le informazioni senza scorrimento interno e integrare i dati specifici dei bot nel pannello «Dettaglio». Verificare badge e stati lunghi senza spostare le altre schede. Dopo aggiunte di metriche, controllare anche la geometria effettiva con CSS a larghezze diverse: i test HTML non rilevano contenuti che si sovrappongono ai pulsanti.

Quando il mercato è chiuso o la finestra impostata del bot non è aperta, la scheda deve rimanere ferma con la dicitura di attesa prevista per quell'opzione: «il bot non deve fare richieste o cambiare stato o colore a random».

**Why:** L'utente ha precisato che l'invecchiamento dell'ultimo ciclo durante un'attesa programmata non deve trasformare l'attesa in un'anomalia.

**How to apply:** Fermare le letture per nuovi ingressi fuori sessione/finestra e dare precedenza all'attesa programmata rispetto alla vetustà del ciclo. Non rinnovare artificialmente i timestamp. Posizioni aperte, ordini pendenti ed esiti incerti mantengono i controlli e le segnalazioni necessari.

Per tutti i bot, l'utente vuole il numero esatto delle posizioni aperte e il capitale impegnato come margine, in euro e percentuale del capitale assegnato, con il margine di ogni posizione nel dettaglio. Non intende il rischio iniziale allo stop.

**Why:** Alla proposta di estendere queste informazioni l'utente ha confermato «Sì, su tutti i bot», chiarendo la distinzione tra capitale impegnato e rischio.

**How to apply:** Mantenere separate le diciture PAPER e DEMO Axi; se il margine non è verificabile, mostrare «Non disponibile», non zero o stime non dichiarate.

«Un limite rispettato dal programma non deve essere etichettato come errore»: dare le giuste etichette alle azioni e risolvere i veri guasti. In caso di interruzioni della comunicazione, il programma deve ritentare automaticamente il ripristino.

**Why:** L'utente ha contestato la classificazione come errore di un ordine fermato dal filtro spread/chase.

**How to apply:** Distinguere blocco di rischio previsto, attesa di sessione, prerequisito non soddisfatto, rifiuto broker, errore tecnico ed esito incerto. Usare l'evidenza del motivo, non il numero identificativo dell'ordine. Il recupero automatico riguarda letture e riconciliazione; non reinviare ordini dall'esito incerto né aggirare autorizzazioni o limiti.

Le scritte rosse devono indicare solo problemi gravi che richiedono l'intervento dell'utente; è sufficiente un avviso arancione se il programma gestisce e ripristina le funzionalità in autonomia.

**Why:** L'utente ha precisato esplicitamente il significato operativo dei due colori.

**How to apply:** Non colorare automaticamente di rosso qualsiasi errore tecnico o esito incerto. Distinguere un tentativo automatico fallito da un impedimento identificato che richiede una correzione manuale. Rendere coerenti schede, registri, dettagli e legenda, mantenendo invariati blocchi di sicurezza e riconciliazione.

Mostrare data e ora negli eventi del registro; un vecchio rifiuto non dimostra un impedimento attuale.

**Why:** L'utente ha richiesto «una data e orario dell'evento» dopo che alcuni rifiuti storici apparivano come richieste attuali d'intervento.

**How to apply:** Indicare il fuso orario e distinguere il momento della richiesta dall'aggiornamento successivo del registro. Non usare la data di riconciliazione come momento del rifiuto e non inventare un orario dell'esito se non è stato registrato.

La perdita di comunicazione non deve eliminare gli ultimi dati visualizzati. L'utente ha confermato una pulsazione solo dei valori non aggiornati: verde se positivi, rosso se negativi, mantenendo leggibile l'ultimo valore rilevato per comunicare attesa/standby. Non far pulsare tutta la card.

**Why:** L'utente ha mostrato valori economici che scompaiono tra due aggiornamenti e ha chiesto di conservarli distinguendone la freschezza.

**How to apply:** Conservare l'ultimo valore verificato, con orario e indicazione esplicita di dato non aggiornato; non presentarlo come corrente né usarlo per autorizzare operazioni. Non inventare valori mai disponibili. Il colore del risultato economico resta distinto dalla gravità dei problemi tecnici.

Per sfondo e cornice delle card, la convenzione approvata distingue due informazioni indipendenti: sfondo verde per P&L totale positivo, rosso per negativo, neutro per zero/nessuna operazione verificata, arancio quando il risultato non è disponibile; cornice verde per collegamento/dati verificati, arancio per recupero automatico, rossa solo per intervento necessario. Senza evidenza di collegamento durante inattività programmata, usare una cornice neutra, non simulare un guasto.

**Why:** L'utente ha chiesto stabilità delle colorazioni, approvando il prospetto con risultato economico distinto dal collegamento e chiedendo una pubblicazione unica delle modifiche.

**How to apply:** Questa convenzione sostituisce la precedente colorazione di tutta la card basata sul solo stato operativo. Il rosso economico non è un allarme tecnico. L'ultimo P&L conservato mantiene il segno e il relativo sfondo, ma i valori scaduti sono esplicitamente non attuali. OFF, attesa sessione e ordine pendente non dimostrano un'interruzione.

Il passaggio visivo da dato attuale a «ultimo noto» deve avvenire non prima di 15 secondi dall'arrivo dell'ultimo dato fresco. Se arriva un nuovo dato fresco, il conteggio riparte; risposte con dati già vecchi non lo riavviano.

**Why:** L'utente ha contestato il passaggio quasi immediato, inferiore a tre secondi, e ha richiesto esplicitamente almeno quindici secondi di stabilità.

**How to apply:** Tenere il tempo di ricezione usato dalla grafica separato dall'orario originale della fonte e dai limiti operativi di freschezza. Le revisioni non correnti dello stesso valore/posizione non devono cancellare né riavviare il conteggio: l'utente ha confermato che altrimenti «Ultimo noto» appare ancora prima dei quindici secondi. Questa tolleranza visiva non autorizza ordini su prezzi scaduti e non trasforma una cache vecchia in un dato fresco.

Anche la dicitura «Salute dati» deve seguire lo stesso intervallo visivo di quindici secondi dall'ultimo dato fresco, azzerato soltanto da nuovi dati verificati.

**Why:** L'utente ha chiesto esplicitamente che «salute dati deve dare come aggiornati per lo stesso timming».

**How to apply:** Allineare la dicitura visibile ai valori conservati; mantenere verifiche operative e cause effettive consultabili in Info. Non mascherare problemi gravi che richiedono intervento né trasformare OFF e attese programmate in dati verificati.

BERTO 1 e ANDREA10 hanno due canali separati, DEMO Axi e simulazione interna. Anche BERTO 3 DEMO MT5 e BERTO 10 nativo DEMO MT4 devono avere schede uniformi alle altre, con gli stessi parametri da confrontare e i dati ricevuti da Axi. I canali PAPER restano separati.

**Why:** Dopo la richiesta iniziale sui due canali di BERTO 1 e ANDREA10, l'utente ha chiesto esplicitamente schede confrontabili anche per BERTO 3 DEMO e BERTO 10 nativo MT4.

**How to apply:** Tenere separati stati, posizioni, risultati e autorizzazioni tra DEMO e PAPER; il canale PAPER di BERTO 1 riusa le sue regole/impostazioni e il feed condiviso, ma resta inizialmente spento e non invia ordini. Uniformare i campi delle schede senza riempire dati nativi mancanti con risultati PAPER o saldi dell'intero conto.
