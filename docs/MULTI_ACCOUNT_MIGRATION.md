# Preparazione dell'integrazione GitHub e della migrazione multi-account

## Stato e limiti

Documento di preparazione. Nessuna migrazione è stata applicata e nessun
pull, merge, push o aggiornamento della produzione è stato eseguito.
L'applicazione continua a usare lo schema corrente.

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

Questo documento non certifica ancora la revisione di tutti i file differenti.

## Inventario in sola lettura

La lettura dei metadati ha confermato che sviluppo e produzione hanno,
per le tabelle interessate, lo stesso insieme di colonne. Non esiste ancora
`trading_accounts`. Non sono stati letti o salvati contenuti finanziari personali.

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

## Fase 1 — Preparazione e attribuzione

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

## Fase 2 — Espansione non distruttiva dello schema

Da implementare nello schema Drizzle, non con migrazioni ad hoc della produzione:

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

## Fase 3 — Applicazione e lettura account-scoped

Implementare il registro/selector del conto e la verifica server-side.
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

## Fase 4 — Vincoli finali e controlli

Solo dopo attribuzione completa e aggiornamento di tutti i writer:

- Rafforzare i vincoli sui dati personali: nessun owner/conto mancante.
- Verificare che dati pubblici e telemetria siano ancora trattati separatamente.
- Eseguire test A/B, due conti dello stesso owner, concorrenza, cache e retry.
- Eseguire regressioni ANDREA10, BERTO, MT4/MT5, rendicontazione e compilazione.
- Ispezionare il diff di Publish: niente DROP, TRUNCATE, overwrite o perdita
  non approvata; fermarsi se emerge drift distruttivo estraneo alla migrazione.

## Quando si può procedere con Git

Il pull resta sospeso: una preparazione non equivale a un'integrazione completa.
Prima occorrono la revisione completa delle differenze, il commit di integrazione
che conservi entrambe le cronologie senza scartare codice e i controlli superati.
Ricontrollare poi `main` remoto. Eseguire `git pull --ff-only` soltanto se il ramo
attuale può avanzare linearmente o risulta già aggiornato. Non forzare la
cronologia, non eseguire reset distruttivi e non aggiornare `main` remoto
senza autorizzazione al push/merge.
