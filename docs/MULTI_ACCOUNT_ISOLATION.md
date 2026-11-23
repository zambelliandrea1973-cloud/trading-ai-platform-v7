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

Il registro account e il contesto verificato sono usati dai percorsi di
memoria decisionale, attribuzione storica e lettura finanziaria generica MT5.
I test PostgreSQL/HTTP verificano due utenti, due conti dello stesso utente,
identificativi falsificati nel corpo, aggiornamenti, duplicati e storico ambiguo.
I bot nativi mantengono i propri contesti già associati e i limiti operativi
per utente/strategia: la nuova selezione non li trasferisce tra conti.

Le colonne legacy sono nullable intenzionalmente: i record non attribuiti non
entrano nei risultati account-scoped. Non dichiarare una conversione totale
del legacy o più istanze simultanee dello stesso bot per effetto del registro.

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

Vedere [l'integrazione compatibile e i limiti di attribuzione](MULTI_ACCOUNT_MIGRATION.md).
