---
name: Recorded bot data policy
description: The user requires recorded bot outputs rather than demonstration numbers, including while trading in DEMO or PAPER.
---

Replace demonstration figures throughout the program with actual recorded outputs from the bots in use, including DEMO execution and internal simulations. Keep their origins distinct. Missing observations are unavailable, not example numbers.

**Why:** The user said “dobbiamo agganciare tutti i dati fittizzi contenuti nel programma a dati reali ottenuti dai vari bot in uso anche se attualmente in modalità demo o simulazione”.

When a future LIVE environment is introduced, its operational views must use only LIVE data; do not fall back to DEMO/PAPER records or mix those results into LIVE totals.

**Why:** The user said “quando si passera a live allora i dati saranno solo quelli live”.

**How to apply:** Retain explicit source and observation-time labels. A working API or bridge is not evidence that a bot is running. This reporting requirement does not authorize enabling LIVE execution.

When a strategy has both PAPER and DEMO instances, show each instance separately in portfolio summaries as well as comparison views; never merge their results.

**Why:** The user asked for correct Axi DEMO and internal-simulation figures to be visible as distinct data sources.

**How to apply:** Use each instance's own broker or simulation ledger and show its platform/channel label beside its figures.

Show monthly and yearly P&L only when the closed-trade history is complete and reconciles to the source's trade count. Capped or filtered history cannot support a full-period total; label it unavailable instead of presenting a partial sum as a total.

**Why:** Period performance must reflect the bot's actual results, not whichever slice of history a connector happened to return.

**How to apply:** Check row counts and required close times/P&L before aggregating. If MT4 only returns its latest 100 trades without proving full-period coverage, keep monthly and yearly totals unavailable.

For cumulative “since start” performance, each bot’s window begins with its first verified closed trade. Do not combine cumulative percentages across bots with different start dates.

**Why:** The user selected the first verified trade for each bot as the start of its cumulative report.

**How to apply:** Keep the lifetime start date visible per bot. Aggregate lifetime percentages or drawdown only when the periods and capital basis are genuinely comparable.

For the Five Brains strategy-comparison card, show its own recorded PAPER performance alongside the BERTO cards: total P&L including open exposure, percentage, open P&L, risk at stop, equity, initial capital and its own closed-trade count. Keep BERTO learning counts separate and unavailable observations explicit.

**Why:** The user explicitly requested the same economic comparison section for Five Brains after its PAPER trading was enabled. This supersedes the earlier proposal-only presentation; learning from BERTO is still not a Five Brains trading result.

**How to apply:** Use the Five Brains PAPER ledger only, never counterfactual learning books or another bot's profits. Enable comparative figures only when the complete, unique closed-trade ledger reconciles with its PAPER balance; incomplete or inconsistent history is not simulated/unavailable, not zero profit. A capped history may require a separately verified aggregate to support totals.

La pagina Mercati deve estrapolare «solo dati e grafici che noi utilizziamo nei nostri trade demo o simulati».

**Why:** L'utente ha limitato esplicitamente il collegamento ai mercati utilizzati dai bot, non a un elenco generico di strumenti.

**How to apply:** Derivare strumenti e contratti dalle configurazioni effettive dei bot dell'utente sul conto/PC selezionato. Non aggiungere watchlist dimostrative, strumenti estranei o contratti alternativi indovinati.
