---
name: BERTO Variante 2
description: User-approved configuration and comparison goal for the first additional BERTO variant.
---

La prima variante aggiuntiva si chiama “Variante 2”. Deve affiancare BERTO principale, non sostituirlo, e consentire di aggiungere altre varianti numerate in futuro.

**Why:** L'utente vuole verificare la bontà delle varianti rispetto a BERTO principale.

**How to apply:** Conservare identità e risultati distinti per ciascuna variante e lasciare invariato BERTO principale.

Per Variante 2 l'utente ha scelto lo standard della guida Breakout QQQ v4.50: rischio del 2% per operazione, trailing di 25 punti, nessun take profit fisso. Ha esplicitamente rifiutato la proposta di usare il TP fisso mantenendo il rischio di BERTO principale.

**Why:** L'utente ha chiarito: “Se il rischio alla lunga ripaga di più o meno deve essere testato”.

**How to apply:** Non riproporre il TP fisso come regola di Variante 2 e non equiparare automaticamente i rischi dei due profili. Confrontare rendimento netto e rischio, senza presupporre che il 2% sia migliore. La scelta delle regole non costituisce attivazione LIVE né prova che il nuovo motore o il collegamento broker siano già implementati.

Per i nuovi trade simulati di BERTO 2, l'utente ha approvato una protezione aggiuntiva: si attiva quando il profitto netto raggiunge il rischio iniziale del trade e protegge il 50% del massimo profitto netto raggiunto. Lo stop non arretra; resta anche il trailing di 25 punti e prevale la protezione più stretta. Rischio del 2% invariato e nessun TP fisso.

**Why:** L'utente vuole ridurre la restituzione dei guadagni dopo un'escursione positiva; ha approvato esplicitamente questa regola dopo l'esempio di un massimo di +200 euro e di un livello protetto di circa +100 euro.

**How to apply:** Applicare solo ai nuovi trade, senza modificare posizioni preesistenti, storico o BERTO principale. Considerare commissioni e slippage nel profitto netto; non presentare il livello di stop come garanzia contro gap o dati mancanti.

Per il confronto simultaneo usare conti DEMO e associazioni bridge distinti, senza indebolire la protezione contro operazioni US500 sovrapposte.

**Why:** Su un conto condiviso i due bot influenzerebbero il capitale disponibile per il dimensionamento dell'altro, alterando il confronto del rischio; condividere l'infrastruttura non implica condividere l'esposizione.

**How to apply:** Riutilizzare software e permessi BERTO, non le posizioni, i risultati o la selezione operativa dell'altro profilo. Un'associazione verificata non autorizza da sola l'avvio.
