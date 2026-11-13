---
name: BERTO 10 PAPER policy
description: Approved scope and evidence boundary for Respinta stop + Rottura 15.
---

BERTO 10 implements the attached v1.20 Respinta stop + Rottura 15 guide as an independent internal PAPER simulation on shared verified market data. It is not Andrea9 or a replacement for any existing BERTO. LIVE must remain disabled.

**Why:** The user requested a separate simulated comparison method while leaving existing bots independent.

**How to apply:** Keep its capital, signals and recorded results separate. Its recorded closed outcomes may inform Five Brains; Andrea9 may display them as evidence only, never add them to its P&L or copy its signals. Missing required native market data must block the affected operation rather than use fabricated candles or guide backtest figures.

The user subsequently authorized integrating an independent BERTO 10 Axi DEMO channel, closing the outgoing bots' DEMO positions and pausing BERTO 1 and ANDREA10 in DEMO while retaining their PAPER simulations and the shared feed for all bots.

**Why:** The user requested «portiamo berto 10 in demo axi e mettiamo in pausa berto1 e andrea10 lasciandoli lavorare solo in simulazione» and confirmed «chiudiamo le posizioni e integriamo berto 10 in demo axi».

**How to apply:** This supersedes the PAPER-only restriction for BERTO 10 development. Keep DEMO identity, consent, reconciliation and performance separate from PAPER and other bots. Confirm native closures rather than changing database positions to closed. Preserve the data service and existing simulations. Integration authorization does not mean the new channel is implemented, installed or activated; publishing and Windows installation remain separate steps.

The later user request in [Adaptive PAPER learning](adaptive-paper-learning.md) supersedes the evidence-only intent for Andrea9: the requested direction now includes adapting its own entry parameters from BERTO outcomes. This does not authorize copying signals or pooling P&L.

Seguire alla lettera le istruzioni del PDF RespintaStop_Rottura15 v1.20 e del corrispondente MQ4 per BERTO 10. Avvisare l'utente se ci sono contraddizioni o dati mancanti, senza sostituire le regole con varianti inventate.

**Why:** L'utente ha ribadito «devi seguire alla lettera le istruzioni nei due documenti ... se ci sono contradizzioni o dati mancanti mi avvisi», dopo aver richiesto la verifica di entrambi gli allegati.

**How to apply:** Verificare ogni comportamento contro entrambi gli allegati prima di implementarlo. In caso di contraddizione, dato mancante o incompatibilità MT5 che richieda una modifica delle regole, segnalare il punto e attendere una decisione invece di scegliere autonomamente una variante. Distinguere LIMIT anticipati, retest dopo toccata mancata e STOP di inversione predisposti dagli eseguiti PAPER ricostruiti. La guida non dimostra da sola la compatibilità MT5.

Per le discordanze segnalate sul filtro EMA e sui ritentativi della Rottura, prevale il MQ4.

**Why:** L'utente ha scelto esplicitamente «MQ4 (consigliato)» per filtro EMA e ritentativi.

**How to apply:** Usare il trigger teorico nel filtro EMA e il comportamento dei segnali del MQ4. Questa scelta non autorizza il ripiego con invio senza stop iniziale: su quel punto l'utente ha chiesto prima di chiarire le conseguenze.

L'utente ha approvato l'allineamento delle regole PAPER al MQ4, senza cambiare il calcolo della size o i costi di esecuzione della simulazione.

**Why:** L'utente ha scelto «Correggi solo le regole» nell'approvazione per questa revisione.

**How to apply:** Allineare i criteri strategici e la rotazione; mantenere separati sizing e costi di esecuzione PAPER. La simulazione ombra della rotazione deve invece seguire le regole MQ4, incluso il costo fisso di mezzo punto per contratto.

Per questa preparazione MT4, attenersi solo alle istruzioni della guida PDF e del pacchetto consegnato; non aggiungere requisiti operativi, passaggi o regole inventati dall'agente.

**Why:** L'utente ha precisato «Non inventarti niente esegui solo le istruzioni del PDF e del pacchetto».

**How to apply:** Seguire le istruzioni dei file consegnati senza estenderle. Se un passaggio non è possibile o le fonti non lo definiscono, fermarsi e riferire il limite senza improvvisare.

L'utente considera BERTO 10 su MT4 e BERTO 10 nel programma la stessa strategia e si aspetta regole identiche. BERTO 10 è funzionante su Axi MT4 DEMO; la lettura degli eseguiti MT4 nel programma resta da verificare.

**Why:** L'utente ha chiesto di rivedere le regole perché dovrebbero coincidere e ha richiesto di distinguere nel Laboratorio i bot per terminale.

**How to apply:** Verificare la parità del motore PAPER con il MQ4, senza presumere che condividano codice. Non presentare trade PAPER come eseguiti MT4 finché importazione, attribuzione e visualizzazione non siano verificate.
