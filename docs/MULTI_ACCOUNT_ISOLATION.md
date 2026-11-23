# Isolamento multi-account: requisito e stato dell'integrazione

## Invariante da conservare da GitHub main

Ogni contesto finanziario personale deve appartenere a un utente autenticato
e a uno specifico conto di trading. Strategie e dati pubblici di mercato possono
essere condivisi; configurazione, rischio, proposte, ordini, posizioni, risultati,
connessioni broker e apprendimento personale no.

Catena obbligatoria:

`utente autenticato -> conto posseduto -> strategia -> rischio/size -> connessione del conto -> ordine`

Un'identità mancante, ambigua o discordante deve impedire l'esecuzione.
Nessun conto precedente, globale o predefinito può essere usato come ripiego.
Il contesto di richiesta deve essere immutabile e l'utente deve provenire
dall'autenticazione, non da un campo inviato dal browser.

I segreti broker restano sul server. Record, report e log devono contenere
identificatori non segreti, non credenziali.

## Stato reale

Questa è una preparazione, non l'attivazione del multi-account.
Le funzioni di controllo del contesto esistono già su Replit, ma questo da solo
non dimostra che tutte le query e tutte le scritture siano account-scoped.
Non dichiarare la separazione completa finché i percorsi dati non sono verificati.

Il LIVE resta disabilitato. La migrazione non autorizza ordini o avvii DEMO.

## Verifiche richieste prima del passaggio

- A non legge né modifica i dati finanziari di B.
- Se A possiede due conti, un conto non legge né modifica l'altro.
- Un conto o una connessione broker altrui vengono rifiutati.
- Richieste concorrenti mantengono contesto, rischio e size distinti.
- Dati storici non attribuiti non vengono presentati come appartenenti al conto.
- Configurazioni e apprendimento personali mantengono entrambi gli identificatori.
- Nessuna API o evento di audit espone segreti.
- Avvio, rendicontazione e riconciliazione ANDREA10/BERTO MT4/MT5 conservano
  proprietà, modalità e conto verificati; PAPER non sostituisce DEMO.

Vedere [la preparazione della migrazione](MULTI_ACCOUNT_MIGRATION.md).
