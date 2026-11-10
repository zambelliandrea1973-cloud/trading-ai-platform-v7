# ANDREA10 — analisi preliminare di integrazione

## Stato

Documento dell'analisi iniziale, seguito dallo sviluppo autorizzato.
Per lo stato aggiornato di implementazione, test e limiti vedere
`ANDREA10-VALIDATION.md`. Nessun ordine reale di test è stato inviato,
nessuna strategia esistente è stata modificata, nessun merge o pubblicazione.

## Fonte esaminata

Repository `zambelliandrea1973-cloud/trading-ai-platform-v7`, branch
`feature/andrea10-statistical-bot`, pull request 7, aperta e draft.
Head esaminato: `1c6c3044ceb6114c316ca57a738bd7e5ede2b5a3`.

La PR aggiunge soltanto tre file sotto `modules/andrea10`: README, motore Python
e cinque test unitari. Non registra bot, endpoint, scheduler o dashboard.
GitHub segnala mergeability clean, ma ciò non dimostra compatibilità con il
workspace attuale, che contiene integrazioni successive e usa un proprio branch.

## Strategia realmente presente

- Richiede almeno 21 barre.
- Confronta la chiusura dell'ultima barra con massimo/minimo delle 20 precedenti.
- BUY sopra il massimo, SELL sotto il minimo.
- Stop al lato opposto del canale; target a una distanza uguale allo stop (1R).
- Non invia ordini, anche quando `risk_authorized` è true.

Il prototipo non definisce strumenti, timeframe, calendario di sessione,
dimensionamento, limiti di rischio, durata massima della posizione o comportamento
alla chiusura del mercato. Non implementa una stima statistica di redditività.
Il confronto con 90 secondi dall'apertura dell'ultima barra non è una politica
riutilizzabile senza definire timeframe e timestamp di chiusura.

Sono inoltre assenti controllo delle lacune, attestazione di candela chiusa,
idempotenza persistente, gestione posizioni e costi di esecuzione.
`risk_authorized` è un parametro del prototipo, non una prova di autorizzazione.

## Architettura osservata e interfacce candidate

| Area | Interfaccia reale | Impiego previsto / limite |
| --- | --- | --- |
| Dati | `sharedMarketFeed.read` e sottoscrizioni persistenti | Consumatore indipendente ANDREA10; nessun polling diretto parallelo al bridge |
| Contratti broker | `broker/contract.ts` | Quote bid/ask, conto, simboli verificati e candele native con provenienza |
| Rischio account-wide | `StrategyModeManager`, `evaluateRiskBudget` | Riutilizzo dei limiti e dei lock; verificare tutte le misure prima di invocarli: campi omessi non sono respinti automaticamente dalla funzione |
| Simulazioni | Servizi Andrea9/BERTO e `demoVirtualExecution.ts` | Riferimenti, non adapter universali: parte delle regole è specifica di BERTO |
| API/autorizzazioni | Router Andrea9 con Clerk e validazione Zod/OpenAPI | Seguire autenticazione e contratti, ma non ereditare implicitamente l'autorizzazione operativa BERTO |
| Ordini Windows | `berto_demo.py` | Esecutore deliberatamente BERTO-only: non aggiungere ANDREA10 ai profili BERTO né riutilizzarne identità, consensi o journal |

Il cervello statistico `statisticalBrain.ts` restituisce punteggio, direzione,
confidenza e motivazioni; non è un esecutore né un'approvazione di rischio.
Andrea9 è una strategia distinta di rientro H1/H4; non va rinominata o duplicata
per ottenere ANDREA10.

## Specifica successivamente confermata dall'utente

US500 e Nasdaq cash USTECH già mappati, H1 chiuse, breakout delle 20 precedenti,
ingresso bid/ask successivo, rischio massimo iniziale 0,25%, una posizione
complessiva, stop sul lato opposto e target 1R, nessun trailing.
Sono ipotesi iniziali da validare, non parametri ottimizzati.

Per DEMO autonomo serve progettare un esecutore distinto con autorizzazione
specifica, idempotenza persistente, riconciliazione e gestione di esiti incerti.
Il bridge installato non può essere dichiarato già pronto a eseguire ANDREA10.

## Validazione ancora da effettuare

- Test del motore, feed, rischio, isolamento e persistenza.
- Test riavvii, timeout, scadenze, dati mancanti e invii dall'esito incerto.
- Backtest cronologico con separazione training/out-of-sample e costi verificati.
- Verifica disponibilità reale dello storico e dei costi: nessun risultato
  numerico deve essere inventato se mancano i dati.
- Prova di non interferenza con BERTO, inclusa l'esposizione su conto netting.
- Nessuna prova Monte Carlo sostituisce evidenza cronologica fuori campione.

Stato richiesto alla consegna: OFF. DEMO richiede nuova conferma dell'utente;
LIVE resta disabilitato. Merge su main e pubblicazione richiedono autorizzazione.
