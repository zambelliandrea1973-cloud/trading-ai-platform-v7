---
name: Recorded bot data policy
description: The user requires recorded bot outputs rather than demonstration numbers, including while trading in DEMO or PAPER.
---

Replace demonstration figures throughout the program with actual recorded outputs from the bots in use, including DEMO execution and internal simulations. Keep their origins distinct. Missing observations are unavailable, not example numbers.

**Why:** The user said “dobbiamo agganciare tutti i dati fittizzi contenuti nel programma a dati reali ottenuti dai vari bot in uso anche se attualmente in modalità demo o simulazione”.

When a future LIVE environment is introduced, its operational views must use only LIVE data; do not fall back to DEMO/PAPER records or mix those results into LIVE totals.

**Why:** The user said “quando si passera a live allora i dati saranno solo quelli live”.

**How to apply:** Retain explicit source and observation-time labels. A working API or bridge is not evidence that a bot is running. This reporting requirement does not authorize enabling LIVE execution.

For the Five Brains strategy-comparison card, keep the SHADOW label and report its P&L as not simulated until actual Five Brains simulated outcomes are available. Do not substitute its current PAPER balance, equity, or trade counters as comparable results; show BERTO learning data separately.

**Why:** Five Brains may produce cycle proposals and learn from BERTO history before it has its own simulated positions. Showing its PAPER book snapshot beside BERTO performance would imply results that do not exist.

**How to apply:** Keep latest-cycle proposal data and BERTO learning counts distinct from Five Brains' own performance. Reconsider the comparison only when Five Brains outcome records are actually available.

La pagina Mercati deve estrapolare «solo dati e grafici che noi utilizziamo nei nostri trade demo o simulati».

**Why:** L'utente ha limitato esplicitamente il collegamento ai mercati utilizzati dai bot, non a un elenco generico di strumenti.

**How to apply:** Derivare strumenti e contratti dalle configurazioni effettive dei bot dell'utente sul conto/PC selezionato. Non aggiungere watchlist dimostrative, strumenti estranei o contratti alternativi indovinati.
