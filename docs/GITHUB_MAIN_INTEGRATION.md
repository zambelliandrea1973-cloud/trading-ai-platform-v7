# Revisione delle differenze con GitHub main

## Riferimenti esaminati

- Base Replit precedente all'integrazione: `30aad5b929626fa5e88808195fd88ee08a392774`.
- GitHub main esaminato: `c068c02faabaeed66bbd126dff7182727c79180a`.
- Primo snapshot della cronologia GitHub: `9f0c0e8`.
- Ramo di lavoro: `integration/github-main-multi-account`.

Le cronologie importate non condividono un antenato Git. Il confronto distingue
quindi il contenuto dei file dalle date e dai messaggi dei commit.

## Risoluzioni semantiche

| File/area aggiornata nella cronologia GitHub | Risoluzione |
| --- | --- |
| `lib/db/src/schema/{broker,trading}.ts` | Portate le separazioni owner/conto nello schema corrente con registro e FK di ownership. Preservati `user_id`, storico, tabelle dei bot e controlli di rischio. Nullable solo per legacy escluso dalle query personali; nessun default inventato. |
| `broker/account-context.ts` | Conservato il contesto immutabile già importato e la validazione Replit più stretta dell'identità. |
| `broker/account-isolation.ts` | Conservate ownership, scope personali e verifiche account; rafforzata la verifica dello scope dei segreti. |
| `broker/contract.ts` | Conservato il contratto corrente, che include quello GitHub ed estensioni native successive. Nessun ripristino dell'interfaccia precedente che perderebbe MT4/MT5 o ANDREA10. |
| `routes/v72.ts` | Conservati i moduli V7.2. Completata l'applicazione reale del contesto alle letture, creazioni e aggiornamenti della memoria decisionale prima non isolati. |
| `app.ts`, `routes/index.ts` | Conservati Clerk, router autenticati e percorsi macchina del bridge, aggiungendo i router account senza cambiare l'autenticazione macchina. |
| `axiRulesSentinel.ts`, `dualStrategyComparator.ts`, `learningMemoryEngine.ts`, `statisticalBrain.ts`, `v72AdvancedAgents.ts`, `v72PerformanceEngine.ts`, `routes/fundamentals.ts` | Il contenuto GitHub è già presente nel codice corrente. Nessuna nuova copia o sostituzione necessaria. |
| `fundamentalBrain.ts`, `masterDecisionEngine.ts`, `routes/decision.ts` | Le funzioni esportate GitHub restano presenti; conservate le estensioni successive per fonti verificate, evidenza istituzionale e rischio mancante. |
| `bertoStrategyEngine.ts` | Le vecchie esportazioni `BERTO_QQQ_PARAMETERS` e `evaluateBertoQqqRetest` sono state sostituite dai motori Golden Setup/BERTO numerati e dalla strategia QQQ corrente. Non riattivare il vecchio modello durante una sincronizzazione. Il vecchio codice resta nella cronologia GitHub conservata dal merge. |
| `test/fundamental-brain.test.ts`, `test/master-decision-engine.test.ts`, `test/v72-performance-resilience.test.ts` | Preservati i test correnti, inclusi i casi aggiunti dopo GitHub. Nessun downgrade ai vecchi contratti. |
| `App.tsx`, `components/shell.tsx`, `main.tsx`, `dashboard-v71.tsx`, `strategy-comparison.tsx` | Conservati autenticazione, navigazione, bot e componenti correnti. Le funzionalità V7.1/V7.2 GitHub sono già incorporate o sostituite dalle viste correnti. |
| `five-brain-copy-fix.ts` | Non ripristinato: il workaround DOM era stato esplicitamente rimosso nel codice Replit. Usare localizzazione e testo React stabile. |
| `docs/BERTO_AI_SHARED_LEARNING.md`, `docs/BERTO_FIVE_BRAINS_COLEARNING_ARCHITECTURE.md`, `docs/V7.1_DECISION_SAFETY_ENGINE.md`, `docs/V7.2_AXI_PERFORMANCE_RESILIENCE.md` | Contenuto GitHub già presente; mantenuto. |
| `docs/MULTI_ACCOUNT_ISOLATION.md` | Conservato l'invariante GitHub e aggiornato lo stato reale dei percorsi implementati e dei limiti operativi. |
| `attached_assets/image_1787589844368.png` | Conservare il blob originale presente soltanto su GitHub; non eliminarlo per effetto dell'importazione. |
| `artifacts/api-server/package.json` | Conservate dipendenze e comandi correnti, incluso `tsx`; aggiunto il comando di regressione multi-account. |

Gli altri file condivisi differenti non hanno nuove modifiche nella sequenza
GitHub successiva al primo snapshot: configurazione Replit, dipendenze aggiornate,
OpenAPI e derivati generati, UI/localizzazione, telemetria e memoria operativa.
Non sostituirli con le versioni dello snapshot precedente. In particolare:

- i client e gli schemi Zod sono rigenerati dallo stesso OpenAPI corrente;
- i file `.replit` e gli artifact mantengono servizi e percorsi del progetto;
- tutte le implementazioni Replit-only, inclusi ANDREA10 e il bridge Windows,
  restano nel risultato;
- non si usa un merge `ours`, un reset o una riscrittura della cronologia;
- la risoluzione dei conflitti deve corrispondere alle decisioni sopra, non a
  una scelta non verificata di un'intera versione.

## Controlli prima del pull

Build frontend e server, typecheck librerie e applicazioni, regressioni
PostgreSQL/HTTP tra utenti e conti, test del bridge e identità del pacchetto.
Lo storico ambiguo viene preservato, non attribuito mediante supposizioni.
Una prova nativa mancante blocca la lettura finanziaria anziché sostituirla.

Il pull deve essere `--ff-only` dopo il merge locale delle cronologie e dopo un
nuovo controllo dell'hash remoto. Questa operazione importa GitHub nel ramo
locale: non aggiorna GitHub main, non pubblica l'app e non modifica il database
di produzione.
