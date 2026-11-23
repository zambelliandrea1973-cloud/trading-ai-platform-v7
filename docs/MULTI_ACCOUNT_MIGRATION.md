# Integrazione GitHub e migrazione multi-account compatibile

## Stato e limiti

Il registro dei conti, le colonne additive e i vincoli compositi sono implementati
nello schema Drizzle e applicati soltanto allo sviluppo, preservando i record
preesistenti. Nessuna modifica di database o pubblicazione è stata eseguita
in produzione. La sezione Git in fondo distingue integrazione locale e push.

## Percorsi implementati

- `decision_memory`: POST, PATCH outcome e GET recent richiedono utente autenticato
  e header `x-trading-account-id`. Il registro verifica ownership. Le query
  filtrano entrambi gli identificativi; il corpo non può sostituirli.
  La deduplicazione è owner/conto/externalId, non globale.
- `GET/POST /api/trading-accounts`: lista personale e registrazione PAPER o
  MT5 DEMO. Per DEMO serve una nuova lettura nativa dal PC posseduto: non basta
  un vecchio heartbeat. La registrazione non seleziona PC operativi né avvia bot.
- `GET /api/trading-accounts/unassigned-history`: solo record legacy della
  memoria con owner autenticato e conto mancante. I record senza owner restano
  conservati ma non possono essere rivendicati attraverso questa API.
- `POST /api/trading-accounts/assign-history`: conferma esplicita, singola,
  transazionale e idempotente. Registra l'audit, non sposta attribuzioni già
  presenti e rifiuta prove broker discordanti.
- In Preferenze il pannello conti consente registrazione, selezione esplicita,
  revisione e attribuzione dello storico. Le query includono utente e conto,
  senza dati segnaposto appartenenti alla selezione precedente.
- `broker_connections`, `paper_proposals`, `paper_analyses`, `audit_events`:
  scope aggiuntivo nullable per preservare il legacy, con vincoli owner/conto.
  Non si riempiono campi mancanti deducendo il conto dall'utente o dal PC attuale.
- `broker_data_status` resta invariato. `broker_account_data_status` conserva
  separatamente stato e data delle letture per owner/conto/endpoint.
- `/broker/account`, `/broker/positions`, `/broker/history`: oltre ai precedenti
  controlli chiave/rete, richiedono un conto MT5 DEMO e una prova dell'identità
  nella risposta finanziaria stessa. Un controllo precedente non è sufficiente.
  Il nuovo bridge allega la prova e ricontrolla il conto dopo la lettura.
  Un bridge vecchio privo della prova viene rifiutato per posizioni/storico:
  nessun dato PAPER o globale lo sostituisce. Il pacchetto aggiornato non viene
  installato automaticamente sul PC Windows.
- L'audit tecnico condiviso esclude gli eventi personali; quote pubbliche e
  contatto del PC non dimostrano disponibilità dei dati di un conto.

## Compatibilità dei bot e attribuzione storica

ANDREA10 mantiene le proprie tabelle, il proprio conto e le restrizioni di
deduplicazione/singola posizione. I report esistenti filtrano owner/conto/modalità.
BERTO conserva owner/strategia/conto/PC e il rifiuto di migrare implicitamente un
portafoglio esistente su altra sorgente. La nuova selezione della memoria non
cambia queste associazioni e non abilita due conti simultanei dello stesso bot.
I writer e gli scheduler nativi continuano a usare i propri contesti verificati:
non ereditano il conto scelto nel browser.

I due record legacy di `decision_memory` non contengono nei metadati esaminati
una prova del conto originale. Uno ha proprietario noto, l'altro no. Rimangono
conservati e separati dai risultati dei conti; il proprietario può confermare
l'attribuzione del proprio record dal pannello quando conosce il conto originale.
Quello senza owner richiede prima una prova della proprietà: non può essere
rivendicato dal pannello. Non si associa uno storico ambiguo al conto oggi
selezionato. Gli eventi tecnici senza owner non diventano risultati finanziari.

Il ramo di lavoro è `integration/github-main-multi-account`.
I riferimenti confrontati sono:

- Replit: `30aad5b929626fa5e88808195fd88ee08a392774`.
- GitHub main: `c068c02faabaeed66bbd126dff7182727c79180a`.

Le cronologie disponibili non hanno un antenato comune. Non usare
`--allow-unrelated-histories` con una scelta automatica di tutti i file di un lato,
né un merge `ours` per far apparire importate modifiche non integrate.

## Esito del confronto

| Area | Decisione di integrazione |
| --- | --- |
| ANDREA10 e bridge Windows/outbound MT4/MT5 | Preservare le implementazioni Replit, assenti da GitHub main. |
| Contesto immutabile utente/conto | Già presente su Replit; conservare la validazione più stretta dell'identità. |
| Controlli ownership broker | Già presenti come funzioni; verificare i loro consumatori, non considerarli prova di copertura completa. |
| `BrokerOrderRequest` account-scoped | Già presente; preservare anche metadati e contratti MT4/MT5 aggiunti dopo la versione GitHub. |
| Schema broker/trading GitHub | Integrare per fasi; non sostituire i file e non rimuovere tabelle, colonne, vincoli o esportazioni attualmente usati. |
| UI, motori e rendicontazione | Revisionare gli hash differenti singolarmente; conservare le versioni correnti quando sostituiscono gli interventi precedenti. |
| Vecchia correzione DOM del testo AI | Non reintrodurla automaticamente: su Replit è stata rimossa; usare la localizzazione e i componenti correnti. |
| Asset presente solo su GitHub | Non cancellarlo dal repository senza una decisione esplicita. |

La revisione Git è distinta dalla compatibilità strutturale del database.

## Inventario in sola lettura

L'inventario iniziale in sola lettura ha preceduto le modifiche dello sviluppo.
In quel momento non esisteva `trading_accounts` in nessuno dei due ambienti.
La produzione non viene modificata durante questa integrazione.

Conteggi osservati durante la preparazione (possono cambiare):

| Tabella | Sviluppo | Produzione | Problema da risolvere |
| --- | ---: | ---: | --- |
| `broker_connections` | 0 | 0 | Nuove connessioni devono avere owner e conto verificati. |
| `paper_proposals` | 0 | 0 | Aggiungere il conto senza perdere l'owner esistente. |
| `paper_analyses` | 0 | 0 | Distinguere analisi pubblica da analisi finanziaria personale. |
| `decision_memory` | 2 | 2 | Esiste un owner storico, ma manca l'attribuzione verificata al conto. |
| `audit_events` | 3.228 | 66.682 | I record contati non hanno owner; non attribuirli automaticamente al proprietario dell'app. |
| `broker_data_status` | 1 | 2 | Il vecchio stato operativo globale non prova la disponibilità di uno specifico conto. |

Questo inventario riguarda le tabelle modificate da GitHub: non sostituisce
l'inventario completo di BERTO, ANDREA10, bridge e apprendimento.

## Criteri conservati per l'attribuzione

1. Inventariare anche tutte le tabelle personali di bot, account bindings,
   dispositivi, report, scheduler e apprendimento.
2. Verificare il proprietario delle identità applicative e delle connessioni;
   l'identificativo broker da solo non dimostra la proprietà.
3. Preparare una mappa revisionata per ogni record personale:
   tabella, chiave storica, utente verificato, conto verificato, approvazione.
4. Segnalare record ambigui come non attribuiti. Non indovinare un conto perché
   è l'unico disponibile, l'ultimo usato o il conto del proprietario dell'app.
5. Trattare la telemetria tecnica separatamente: non è storico finanziario personale.

`scripts/src/multi-account-migration-preflight.ts` valida una mappa in memoria.
Non connette database, non esegue SQL e non attribuisce record automaticamente.
Un risultato positivo certifica soltanto quella mappa, non l'intera migrazione.

## Criteri dell'espansione non distruttiva

L'espansione è definita nello schema Drizzle, non in DDL di produzione:

- Aggiungere un registro dei conti con owner obbligatorio e chiave univoca
  owner/conto; nessuna modalità LIVE abilitata per effetto della migrazione.
- Aggiungere l'account scope alle tabelle personali senza eliminare il vecchio
  `user_id`, le chiavi storiche o le tabelle di controllo rischio.
- Introdurre inizialmente colonne nullable per i record legacy da attribuire.
  Questa tolleranza di storage NON autorizza a esporli in percorsi account-scoped.
- Le nuove scritture account-scoped devono richiedere entrambi gli identificatori
  e verificare ownership prima di salvare.
- Impedire riferimenti owner/conto discordanti con vincoli compositi coerenti;
  nessun indice univoco deve unire storici di conti diversi.
- Conservare `broker_data_status` per la compatibilità operativa; introdurre
  stato personale separato, anziché rinominare la sua chiave prima del backfill.
- Non trasformare gli eventi tecnici storici senza owner in audit personali.

Provare la transizione prima su PostgreSQL isolato con righe legacy popolate,
non soltanto su un database nuovo. Verificare conteggi e identità delle righe.

## Regole di lettura e scrittura

Il registro/selector del conto è accompagnato dalla verifica server-side.
Il client può selezionare il conto, ma non determinarne il proprietario.
Aggiornare query, scritture, cache, chiavi di idempotenza, job e riconciliazione.
Una cache non può essere condivisa tra utenti/conti; cambiare conto deve
invalidare la visualizzazione personale precedente.

L'attribuzione dei dati deve essere esplicita, revisionata e idempotente.
Finché mancano prove, conservare le righe storiche senza esporle come dati del
conto selezionato. Non aggiungere codice di migrazione all'avvio o alla build.

Per il database Replit gestito, le modifiche strutturali della produzione
passano esclusivamente dal confronto schema di Publish, dopo verifica e
approvazione. Non generare script DDL che puntino alla produzione.
La preparazione attuale non autorizza pubblicazione o scritture in produzione.

## Vincoli conclusivi prima della pubblicazione

Finché esiste storico ambiguo, le colonne legacy restano nullable. Solo dopo
attribuzione completa si possono valutare vincoli NOT NULL ulteriori:

- Rafforzare i vincoli sui dati personali: nessun owner/conto mancante.
- Verificare che dati pubblici e telemetria siano ancora trattati separatamente.
- Eseguire test A/B, due conti dello stesso owner, concorrenza, cache e retry.
- Eseguire regressioni ANDREA10, BERTO, MT4/MT5, rendicontazione e compilazione.
- Ispezionare il diff di Publish: niente DROP, TRUNCATE, overwrite o perdita
  non approvata; fermarsi se emerge drift distruttivo estraneo alla migrazione.

## Verifiche eseguite

- Typecheck delle librerie, API e frontend; build del frontend e del server.
- 23 test API/broker, comprendenti PostgreSQL e HTTP per due owner, due conti,
  falsificazione del corpo, duplicati, aggiornamenti, FK, sovrapposizione delle
  richieste, stato letture separato e attribuzione idempotente.
- 8 test del validatore offline e 25 test Python del bridge; identità coerente
  tra sorgenti bridge, pacchetto e manifest API.
- Prova browser autenticata con un nuovo utente di test e due conti PAPER:
  registrazione, checkbox obbligatoria, attribuzione, cambio conto senza dati
  della selezione precedente, rifiuto del conto falso e del trasferimento di
  attribuzione. Tutti i dati finanziari di test sono stati rimossi; i due record
  legacy sono rimasti invariati. Nessun PC o bot reale è stato azionato.
- Il diff successivo delle nuove tabelle non ripropone vincoli owner/conto.
  Il toolkit segnala ancora nomi di vincoli legacy preesistenti non modificati
  da questa integrazione: revisionare il diff Publish, senza forzarlo.

## Esito Git

Le differenze sono state risolte secondo `GITHUB_MAIN_INTEGRATION.md` in un
worktree temporaneo, mantenendo fuori dall'app i conflitti intermedi.
Il merge locale `597f072e43377ea5cb5c1e91c20197ddb1bea7f2` conserva entrambi
i genitori e include GitHub main `c068c02faabaeed66bbd126dff7182727c79180a`.

Ricontrollato il riferimento remoto, eseguito
`git pull --ff-only github main`: risultato `Already up to date`.
Nessun force, reset, push o pubblicazione. Il ramo locale contiene quindi
GitHub main e l'integrazione corrente; non è una dichiarazione che GitHub main
o il deployment siano stati aggiornati con il codice Replit più recente.
