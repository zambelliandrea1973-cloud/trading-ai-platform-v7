---
name: BERTO quote freshness
description: User-required safety boundary when improving recovery from delayed native quotes.
---

L'utente ha sostituito il precedente limite di cinque secondi con:
“Dieci secondi di attesa e dieci sul prezzo”.
Il limite approvato è quindi dieci secondi per la risposta del bridge e dieci
secondi per l'età originale del tick, sia per i lettori PAPER sia per BERTO DEMO.

**Why:** L'utente ha esplicitamente autorizzato questa modifica dopo aver distinto
attesa del trasporto ed età della quotazione. La precedente istruzione di mantenere
cinque secondi non è più attuale.

**How to apply:** Ottimizzare acquisizione e recupero dei prezzi. Riprovare le
letture con limiti espliciti, non gli invii di ordini dal risultato incerto.
Se non arriva un tick verificabile entro dieci secondi di età, non autorizzare
nuovi ordini. Non estendere ulteriormente le soglie senza approvazione.
Il controllo locale del bridge Windows è indipendente: una modifica server non
aggiorna automaticamente la copia in esecuzione sul PC.

Tenere separati l'età del tick e il tempo concesso al trasporto outbound.
L'attesa della richiesta in coda al PC non è l'età della quotazione restituita.

**Why:** Un PC in contatto può rispondere correttamente ma perdere una richiesta
perché il timeout comprende anche il tempo precedente alla sua presa in carico.
Usare lo stesso limite per trasporto e tick produce falsi problemi di connessione.

**How to apply:** Migliorare il budget di comunicazione senza cambiare il controllo
sui timestamp originali dei prezzi. Distinguere con errori tipizzati i timeout di
sola lettura dagli invii di ordini incerti; consentire solo recuperi rapidi limitati
delle letture, mantenendo il normale backoff dopo l'esaurimento dei tentativi.

Nella diagnosi dei timeout, separare sempre il PC selezionato dagli altri PC
associati e distinguere richieste mai prese in carico da risposte lente.

**Why:** Un vecchio PC non più in contatto può accumulare richieste scadute e
falsare le statistiche aggregate; anche sul PC attivo un timeout prima della
presa in carico non dimostra una perdita della connessione Internet.

**How to apply:** Confrontare contatto recente, attesa in coda e tempo successivo
alla presa in carico sul dispositivo interessato prima di attribuire la causa
alla rete, al terminale o all'elaborazione MT5.

Accorpare letture identiche solo finché attendono la presa in carico del PC,
non dopo l'inizio della lettura e mai per comandi di esecuzione. Non conservare
risposte completate come cache dei prezzi.

**Why:** Una nuova richiesta successiva a un ordine o a una riconciliazione deve
ricevere un nuovo campione, non la risposta di una lettura iniziata prima.

**How to apply:** Conservare separati dispositivo, percorso completo e budget
di timeout, senza estendere la scadenza originale né riscrivere i timestamp.
L'accorpamento locale al processo non garantisce deduplicazione fra più processi:
tenerne conto quando si valutano i risultati sul pubblicato.

Limitare anche le letture di strumenti diversi lanciate insieme sul PC comune,
non soltanto i duplicati identici.

**Why:** Durante la diagnosi il bridge restava in contatto, ma molte letture
scadevano prima della presa in carico: le richieste concorrenti consumavano il
budget di trasporto aspettando altre letture, non dati di mercato nuovi.

**How to apply:** Ridurre la concorrenza del lavoro PAPER prima di aumentare i
timeout. Conservare la priorità dei controlli nativi e misurare il risultato sul
PC selezionato dopo la pubblicazione; i test locali non dimostrano la riduzione
dei timeout sul collegamento Windows reale.

La precedenza assoluta di tutte le letture native può impedire al flusso comune
PAPER di ottenere un turno, anche con una sola sua acquisizione in coda.

**Why:** La diagnosi sul pubblicato ha mostrato soprattutto scadenze prima della
presa in carico, con attese vicine all'intero budget di dieci secondi; le letture
effettivamente prese in carico richiedevano molto meno tempo. La sola deduplicazione
e serializzazione del produttore non elimina questa forma di attesa.

**How to apply:** Mantenere esecuzione e controlli critici davanti; dopo tre
secondi promuovere le sole letture comuni davanti alle letture ordinarie.
Preservare FIFO nella classe, isolamento del PC, autenticazione e scadenza originale.
La promozione non garantisce un turno davanti a lavoro critico continuo e non
autorizza mai tick più vecchi del limite approvato.

Un errore transitorio del flusso comune non deve nascondere il successivo campione
verificato; un evento arrivato durante una valutazione deve provocare un nuovo
passaggio, non essere considerato consumato soltanto dal momento di fine ciclo.

**Why:** Sul collegamento reale arrivavano campioni verificati mentre tutti i
simulati restavano in attesa. Una cache di errori e un risveglio perso possono
consumare la finestra utile anche dopo aver corretto l'attesa nella coda.

**How to apply:** Verificare il recupero dall'attesa alla pubblicazione successiva,
oltre alla sola validazione del campione. I controlli periodici devono funzionare
anche se il campione è stato acquisito da un'altra replica e non genera un evento
nel processo che esegue il bot.

L'utente richiede una connessione dati stabile e continuativa: a mercato chiuso
vuole “in attesa di apertura sessione”; a mercato aperto gli stati ordinari devono
essere attesa segnale, in trade o fuori dalla finestra d'ingresso impostata.
L'attesa dei dati Axi DEMO o del prezzo deve essere rara, non un'alternanza abituale.

**Why:** L'utente teme che l'intermittenza impedisca nuovi ingressi e aggiornamenti
delle posizioni, facendo perdere opportunità di trade.

**How to apply:** Valutare la continuità dei dati effettivamente utilizzabili,
non solo il contatto del PC o la stabilità visiva dei badge. Non soddisfare questa
richiesta nascondendo guasti o allargando il limite di freschezza già approvato.

Nella continuità del feed misurare anche l'attesa della risposta del server,
non soltanto l'acquisizione MT5 e il trasporto verso il PC.

**Why:** La diagnosi del 2026-11-04 ha trovato pubblicazioni HTTP riuscite ma
lente (p95 circa 7,4 secondi) con PC ancora in contatto e campioni talvolta oltre
il limite. Questo non identifica una causa unica e non dimostra che Internet cada.

**How to apply:** Separare i tempi dei controlli della sorgente e della persistenza;
verificare ogni ottimizzazione dopo la pubblicazione sul PC selezionato, senza
confondere una riduzione delle operazioni al database con un miglioramento live
già misurato.

Quando la coda MT5 si satura, le letture statistiche complete usate dalle
strategie (prezzi, candele e verifiche di rischio) devono precedere le letture
di mercato richieste soltanto per i grafici.

**Why:** L'utente ha chiesto di proteggere la continuità di prezzi e candele senza
perdere ingressi e senza falsare la valutazione dei bot.

**How to apply:** Promuovere solo letture statistiche in sola lettura già invecchiate
in coda. Lasciare davanti comandi di esecuzione, stato BERTO e posizioni; non
alterare FIFO a parità di priorità, scadenze o freschezza dei dati.

L'utente richiede di tralasciare le letture scadute e concentrarsi su dati nuovi
utilizzabili per gli ingressi e la gestione delle posizioni aperte, senza consumare
risorse inseguendo segnali inutilizzabili.

**Why:** L'utente ha contestato gli avvisi quasi permanenti di dati incompleti
e ha chiesto un recupero operativo, non soltanto nuove etichette.

**How to apply:** Non estendere una scadenza vecchia per recuperare una lettura.
Un campione sostitutivo deve usare solo il budget residuo della richiesta attuale,
compresa l'attesa delle verifiche di accorpamento al database. Non creare lavoro
abbandonato dopo la scadenza del chiamante. Isolare la manutenzione della coda
per dispositivo, affinché le vecchie richieste di un PC inattivo non blocchino
quello operativo. Queste ottimizzazioni non autorizzano a scartare prove di
esecuzione o a reinviare ordini incerti; non promettere risultati di trading.
