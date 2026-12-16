---
name: Adaptive PAPER learning
description: User goal for Five Brains and Andrea9 to adapt entry parameters from BERTO outcomes.
---

The user wants Five Brains and Andrea9 to operate in simulation, learn from other BERTO bots' performance and rewrite their own entry parameters, not merely display other bots' statistics.

**Why:** The user explicitly requested «vederli lavorare, apprendere e riscrivere i propri parametri d'ingaggio appresi dalle performance degli altri berto».

**How to apply:** This supersedes the earlier evidence-only intent for Andrea9, but does not authorize copying BERTO orders, pooling P&L, changing BERTO strategies or broker execution. Verify the actual runtime integration and published version before describing learning as active; a standalone learning module or displayed statistics are not operational adaptation.

The user explicitly chose adaptive risk as well as adaptive entry parameters for both PAPER bots. The maximum risk ceilings have not yet been agreed.

**Why:** When asked whether to keep risk limits fixed during learning, the user selected «Anche rischio adattivo».

**How to apply:** Include evidence-based risk adjustment in the requested scope, with explicit maximum ceilings. This is not permission for unbounded risk, automatic broker orders or LIVE execution.

Learning must evaluate the individual rules of BERTO bots currently running in simulation, identifying rules with better profitability and smaller losses and adapting risk from those results. It is not merely an aggregate BUY/SELL win-rate adjustment or a display of each bot's total profit.

**Why:** The user clarified «l'apprendimento serve proprio ad adattare anche il rischio in base ai risultati ottenuti dalle singole regole dei berto attualmente in simulazione decidendo quale regole sono più profittevoli e con minori perdite possibili».

**How to apply:** Preserve rule-level attribution and distinguish evidence about an entire strategy from evidence about an individual rule. Do not claim rule-level learning exists when only whole-bot outcomes are available. The unanswered risk-ceiling question does not establish approval of the proposed percentages.

The requested learning includes successes, losses and missed gains caused by unsuitable rules.

**Why:** The user explicitly clarified that learning must include «anche sulle perdite o i mancati guadagni subiti a causa di regole sbagliate».

**How to apply:** Include rejected or missed opportunities in the evaluation scope, not just closed trades. Treat alternative-rule outcomes as counterfactual simulations, separate from actual PAPER outcomes; a missed gain or single loss does not by itself establish that a rule was wrong.

Andrea9 exists to continuously evaluate the positive and negative results of the active BERTO strategies under their own established rules and adapt its behavior toward the most profitable strategy or combination. The user repeated that negative outcomes must inform loss reduction, not just profitable outcomes.

**Why:** The user confirmed «è il motivo per cui è stato creato» and reiterated «apprende sia dai risultati positivi che da quelli negativi».

**How to apply:** Make negative evidence actionable through risk reduction, rejection or replacement of deteriorating alternatives, while continuing observation for recovery. Do not promise zero losses or an absolute optimum. The user accepted completing the integration while keeping the current risk limits for now; future increases still need explicit ceilings.

In simulazione Andrea9 deve iniziare a sperimentare e modificare progressivamente le regole mentre la base dati cresce; non deve aspettare una validazione completa per iniziare a imparare.

**Why:** L'utente ha corretto esplicitamente l'impostazione troppo restrittiva: «da qualche parte si deve pur iniziare ... siamo pur sempre in simulazione e in apprendimento».

**How to apply:** Distinguere prove PAPER sperimentali, attive anche con campioni piccoli, da strategie dichiarate validate. Aggiornare le prove in modo tracciabile usando guadagni e perdite già osservati, senza dati futuri, profitti garantiti, modifiche retroattive alle posizioni o superamento dei limiti di rischio. I nuovi metodi esterni restano nello studio separato finché non è autorizzata un'integrazione operativa.

La stessa esplorazione progressiva è richiesta per Five Brains, con i cinque cervelli in concerto a influenzare gli ingressi e con verifica effettiva delle informazioni e autorizzazioni necessarie.

**Why:** L'utente ha chiesto esplicitamente di estendere la logica di Andrea9 a Five Brains e di controllare ogni cervello, non solo di mostrare risultati BERTO.

**How to apply:** Apprendere da esiti positivi e negativi, inclusi i propri esiti PAPER e alternative simulate distinte. Questo supera il precedente divieto di apprendere dai propri trade Five Brains. Preservare il ruolo del cervello sicurezza, i requisiti delle notizie e l'assenza di ordini broker; non dichiarare operatività immediata se mancano informazioni verificate.

BERTO11 deve essere una fonte PAPER distinta, basata sulle regole v1.24 consegnate dall'utente. I suoi esiti chiusi, attribuiti a mercato e regola, devono alimentare l'apprendimento PAPER di Five Brains e ANDREA10; non devono cambiare il canale DEMO di ANDREA10.

**Why:** L'utente ha chiesto di creare BERTO11 in simulazione con dati Axi MT4 DEMO e di usare le sue performance per addestrare Five Brains e ANDREA10.

**How to apply:** Solo evidenze PAPER chiuse e verificate possono aggiornare l'apprendimento. BERTO11 fornisce evidenza US500: non trasferirla a USTECH/NASDAQ. Mantenere separati i conti e i risultati MT4 DEMO, PAPER e ANDREA10 DEMO; non copiare segnali, modificare posizioni aperte o superare i limiti di rischio già in vigore.

Five Brains deve valutare e apprendere separatamente per US500 e USTECH: candele, segnali, prove e risultati di un mercato non certificano l'altro. Il portafoglio PAPER mantiene comunque una sola posizione reale complessiva.

**Why:** L'utente ha chiarito che mercati diversi producono prezzi e candele diversi e ha scelto una sola posizione totale tra US500 e USTECH.

**How to apply:** Isolare feed, sorgenti di apprendimento, runtime e storico per mercato; attribuire a ogni posizione e trade il proprio simbolo; gestire una posizione esistente sul suo stesso mercato prima di analizzarne un altro. Se manca una fonte essenziale compatibile con USTECH, non sostituirla con dati US500 né aggirare i controlli.

Non mostrare BERTO 10 come statistica separata nel confronto Five Brains: attribuire internamente gli esiti a bot e regole, lasciando che evidenze positive e negative più solide pesino maggiormente. Collegare, quando registrati, i segnali d'ingresso/uscita alle escursioni delle candele e offrire ad Andrea9 scenari storici condizionali per le posizioni aperte.

**Why:** L'utente ha chiarito che ogni bot può fornire elementi vincenti o perdenti, che il risultato del bot più efficace deve influire maggiormente senza una statistica BERTO 10 separata, e che Andrea9 deve simulare i possibili andamenti delle posizioni aperte.

**How to apply:** Non trasformare P&L non realizzato o percorsi mancanti in profitti; distinguere MFE, MAE e giveback osservati dagli scenari su candele storiche. Dichiarare periodo, numerosità, costi e limiti, non promettere precisione futura e non cambiare stop o ordini di una posizione già aperta.

Prima di adottare le strategie migliori dei bot BERTO, Andrea9 e Five Brains devono raggiungere 15 trade chiusi per strategia, valutati separatamente per mercato. La scelta deve confrontare i risultati registrati con il potenziale di regole alternative che potrebbero aumentare il profitto. Dopo l'adozione, il confronto si ripete ogni 15 nuovi dati e include le performance PAPER ottenute nel frattempo.

**Why:** L'utente ha chiesto «un limite di trader osservati per iniziare ad adottare» le strategie migliori dei vari BERTO, ha scelto di contare i trade chiusi per strategia e ha fissato la soglia a 15; ha poi richiesto nuovi cicli di 15 dati, includendo le performance proprie.

**How to apply:** Tenere separati gli esiti registrati e i controfattuali; confrontare regole alternative senza trasferire risultati tra mercati. La composizione esatta dei 15 dati successivi va chiarita prima di implementare il conteggio a blocchi.
