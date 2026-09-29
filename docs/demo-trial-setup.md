# Configurazione prova DEMO (senza ordini MT5)

La pipeline è read-only verso Axi/MT5. Le operazioni virtuali possono essere registrate solo con input e costi verificati; in assenza di tali dati lo stato è `WAIT_DATA`. `executionEnabled=false`, `decisionInfluence=false` e LIVE restano disabilitati.

## Permessi e conto

- Impostare **sul server**, come variabile d'ambiente `ADMIN_CLERK_USER_IDS`, una lista di ID utente Clerk amministratore separati da virgola. Non inserire gli ID nel repository o nel frontend. Se la variabile manca, nessuno può concedere permessi.
- Per il collegamento al conto condiviso del bridge, impostare separatamente `STRATEGY_DEMO_ACCOUNT_BINDING_ADMIN_IDS` con gli ID Clerk degli amministratori autorizzati a collegare **solo il proprio utente**. Senza questa variabile, il collegamento del conto è negato. Un permesso per la strategia non implica la proprietà del conto broker.
- L'amministratore assegna separatamente `BERTO_GOLDEN_SETUP` e `FIVE_BRAINS_STRATEGY` nella pagina Confronto strategie. Un utente senza permesso non può eseguire la strategia.
- Il conto MT5 usato dalla prova deve essere selezionato esplicitamente e verificato contro lo snapshot del bridge. L'identità del conto broker non dimostra automaticamente che il conto appartenga a un utente Clerk: fino a una verifica di proprietà/autorizzazione separata, non concedere a utenti generici l'accesso ai dati del conto.

## Dati esterni

- Il contratto per il servizio Windows/VPS è in [mt5-bridge-protocol.md](mt5-bridge-protocol.md); le istruzioni di implementazione sono in [mt5-bridge-windows-vps-implementation-spec.md](mt5-bridge-windows-vps-implementation-spec.md). Il codice del servizio esterno **non** è in questo repository. Verificare sul conto scelto gli endpoint read-only per simboli broker e candele native M1, inclusa la sessione precedente.
- QQQ richiede la candela giornaliera precedente proveniente da Investing.com. Solo se esiste un endpoint JSON esplicito **autorizzato e verificato**, configurare sul server `DEMO_QQQ_DAILY_ENDPOINT`, `DEMO_QQQ_LICENSED=true`, `DEMO_QQQ_VERIFIED=true`, `DEMO_QQQ_VERIFICATION_EVIDENCE` e, se necessario, `DEMO_QQQ_CACHE_TTL_MS`. Non sostituire la fonte con un sito simile o con uno scraping della pagina. La configurazione dichiarata non costituisce da sola prova indipendente della licenza o dell'origine: verificare il contratto e il payload del fornitore.
- Macro/notizie, fondamentali, risultati tecnici e statistici dei Cinque cervelli devono arrivare da fornitori realmente configurati con timestamp e provenienza. Senza questi feed, la valutazione automatica resta in `WAIT_DATA`; l'eventuale rinormalizzazione dei pesi vale soltanto per i cervelli opzionali secondo il motore esistente.
- Le quotazioni correnti non ricostruiscono candele M1 o spread/riempimenti storici. Per registrare operazioni virtuali occorrono prezzi eseguibili, spread, slippage e commissioni verificabili per ingresso **e** uscita; senza evidenza la proposta non diventa un'operazione.

## Stato e verifica

Il ciclo e le fonti sono visibili in Confronto strategie. La [matrice degli input](../artifacts/api-server/docs/demo-input-quality-matrix.md) distingue i campi richiesti da quelli opzionali. Non interpretare un ciclo eseguito o un permesso DEMO abilitato come prova di redditività: solo operazioni virtuali **chiuse**, con provenienza verificata, entrano nelle metriche di confronto.