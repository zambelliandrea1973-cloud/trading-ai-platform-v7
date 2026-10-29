---
name: Recorded bot data policy
description: The user requires recorded bot outputs rather than demonstration numbers, including while trading in DEMO or PAPER.
---

Replace demonstration figures throughout the program with actual recorded outputs from the bots in use, including DEMO execution and internal simulations. Keep their origins distinct. Missing observations are unavailable, not example numbers.

**Why:** The user said “dobbiamo agganciare tutti i dati fittizzi contenuti nel programma a dati reali ottenuti dai vari bot in uso anche se attualmente in modalità demo o simulazione”.

When a future LIVE environment is introduced, its operational views must use only LIVE data; do not fall back to DEMO/PAPER records or mix those results into LIVE totals.

**Why:** The user said “quando si passera a live allora i dati saranno solo quelli live”.

**How to apply:** Retain explicit source and observation-time labels. A working API or bridge is not evidence that a bot is running. This reporting requirement does not authorize enabling LIVE execution.
