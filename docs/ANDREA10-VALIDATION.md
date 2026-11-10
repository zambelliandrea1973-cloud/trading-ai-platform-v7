# ANDREA10 — implementazione e validazione

Data: 10 novembre 2026. Solo workspace di sviluppo.

Aggiornamento: l'utente ha richiesto la preparazione di una sperimentazione
DEMO senza attendere il backtest completo. Verifiche locali e prerequisiti
operativi aggiornati: [ANDREA10-DEMO-PREPARATION.md](ANDREA10-DEMO-PREPARATION.md).
La validazione economica resta incompleta; non equivale al consenso operativo.

## Esito

Il nuovo bot è integrato nel codice e nell'interfaccia. **La sperimentazione
DEMO è stata autorizzata dall'utente**, senza validazione di redditività.
Il gate dedicato è stato aperto nello sviluppo dopo le verifiche tecniche e
locali; non equivale a un avvio, né eredita consenso BERTO.
Stato iniziale OFF; LIVE non è un'opzione. Pubblicazione separatamente autorizzata.

Nessun merge GitHub, nessuna pubblicazione, nessuna attivazione e nessun ordine
inviato a un broker durante lo sviluppo. I test di invio usano esclusivamente
un terminale fittizio locale. Le fixture PostgreSQL vengono annullate.

## Modifiche

- Motore TypeScript indipendente ricavato dalla regola breakout del prototipo
  Python della PR, senza importare altri motori di strategia.
- Scanner US500/USTECH su H1 chiuse. Conferma della chiusura tramite tick;
  finestra di ingresso di 90 secondi dalla chiusura e tick entro 10 secondi.
  I segnali più vecchi vengono scartati, non riaccodati.
- Prezzo d'ingresso bid/ask successivo, stop al lato opposto del canale,
  target 1R, nessun trailing. Il controllo lotto arrotonda verso il basso.
- Limite iniziale 0,25% con commissioni e slippage; controllo nativo separato
  con `order_calc_profit`, `order_calc_margin` e specifiche del simbolo.
  Il Risk Brain account-wide può imporre condizioni più restrittive.
- Tabelle ANDREA10 dedicate, deduplicazione persistente del segnale, indice
  univoco parziale che impedisce due posizioni attive fra simboli/modalità.
  Un lease e una verifica finale impediscono a un ciclo vecchio di annullare OFF.
- Unico feed condiviso Axi/MT5, consumatore ANDREA10 identificato. Nessun
  polling di mercato parallelo. Il feed attuale richiede ancora il contesto
  di lettura Axi già configurato nella piattaforma: non è un'autorizzazione
  operativa di BERTO.
- Riconnessione tramite scheduler e feed esistenti, senza trasformare dati
  mancanti in valori zero o timeout in chiusure.
- Esecutore Windows separato: magic/commenti, consenso locale, journal SQLite
  e famiglie di comandi propri. Un esito incerto non autorizza un secondo invio.
  Un rifiuto attestato prima di `order_send` è distinto da un timeout incerto.
- Riconciliazione su conto, posizione e timeline dei deal: volumi aperti/chiusi,
  commissioni, swap e fee. Assenza della posizione da sola non prova chiusura.
  Attribuzione dubbia o contaminata da altra strategia resta bloccante.
- Target riconfermato rispetto al prezzo di eseguito nativo; solo il TP può
  essere riallineato a 1R, senza spostare lo stop o intervenire su BERTO.
- API autenticate e pagina `/andrea10`, con storico, scanner, statistiche,
  costi espliciti e controlli di modalità. Nessuna attivazione al caricamento.
  Metriche senza evidenza restano non disponibili, non profitto zero.
- Bridge 1.7.6 preparato nel workspace. Il pacchetto non è stato pubblicato
  o installato sul PC dell'utente. L'installazione ordinaria non crea consenso
  ANDREA10 né avvia il bot.

## Limiti e criticità prima del DEMO

1. **Backtest Axi reale fuori campione non eseguito.** Non è stato fornito nel
   workspace un dataset bid/ask Axi completo con costi storici verificabili.
   La successiva ispezione in sola lettura della produzione ha confermato
   la presenza di OHLC H1 e snapshot correnti, non di un archivio bid/ask completo.
   Il replay testato con fixture dimostra il comportamento del codice, non
   un rendimento atteso. Non viene presentata alcuna stima di profitto.
2. Il replay di portafoglio US500+USTECH è ora implementato, con un solo capitale
   e una sola posizione complessiva. Priorità a parità di timestamp US500 poi
   Nasdaq, stabilita prima dei risultati; periodi IS/OOS indipendenti.
3. Il replay addebita finanziamenti storici documentati, richiedendo un evento
   esplicito per ciascun rollover NY17 attraversato. In assenza di evidenza
   resta bloccato, senza presumere costo zero. PAPER utilizza una stima
   conservativa dello swap nativo noto, senza presumere crediti, mentre in
   DEMO i risultati devono derivare dai deal effettivi.
4. Le normali pause Axi non interrompono più il campione delle 21 barre reali.
   Le barre mancanti durante orari aperti e le eccezioni non documentate restano
   bloccanti. Nel campione reale di 500 H1 per strumento sono state rilevate
   22 chiusure programmate e nessuna lacuna inspiegata, per ciascuno. Questo
   non dimostra la continuità dello storico tick né certifica tutte le festività.
5. L'esecutore richiede FOK; non sostituisce silenziosamente un'altra politica
   di riempimento. Il terminale Windows reale ha ora confermato il bit FOK
   per US500 e USTECH; questo non prova l'accettazione di un futuro ordine.
   Consenso dedicato e riconciliazione locale aggiornata restano da completare.
6. L'esecuzione ANDREA10 DEMO richiede un conto hedging; il netting è bloccato.
   Il conto associato è stato confermato DEMO e hedging dalla diagnostica locale.
   Senza cambiare BERTO, sul netting non sarebbe possibile garantire che un suo
   futuro ingresso non si fonda con una posizione ANDREA10 già aperta. Anche
   su hedging una posizione altrui sul simbolo o ordini pendenti non qualificati
   bloccano nuovi ingressi; non vengono cancellati o modificati.
7. Lo 0,25% è un limite di rischio stimato **prima dell'ingresso**, non una
   garanzia sulla perdita realizzata: gap, slippage e finanziamento futuro
   possono farla differire. Non viene dichiarata una perdita massima garantita.

## Verifiche tecniche

- Ultima suite dedicata della prima integrazione: **15 test TypeScript e 13 test Python superati**,
  inclusi PostgreSQL e la proibizione del netting.
- Verifica browser autenticata su desktop e mobile superata: OFF dopo
  caricamento e ricaricamento, nessuna POST di attivazione, LIVE disabilitato,
  DEMO bloccato, metriche mancanti non trasformate in zero. Il dialogo di
  conferma non è stato esercitato: con i costi vuoti il relativo controllo
  resta disabilitato. Nessuna modalità è stata attivata per il test.
- Suite ANDREA10 TypeScript: motore, prezzi eseguibili, rischio, timestamp,
  lacune, separazione delle famiglie ordini, riconciliazione, HTTP e PostgreSQL.
- Suite Windows ANDREA10 su terminale fittizio: consenso indipendente,
  divieto LIVE, rischio nativo, duplicati, crash dopo possibile effetto broker,
  scadenze, isolamento da BERTO e protezione dedicata.
- Regressioni BERTO: 73 test TypeScript superati e 26 test Python superati.
- Regressioni outbound: 36 superati, un test PostgreSQL opzionale saltato.
- Suite Python completa del bridge eseguita durante lo sviluppo: 163 test,
  due saltati perché specifici di Windows. Le successive modifiche al modulo
  ANDREA10 sono verificate anche nella sua suite dedicata.
- Controlli TypeScript API/frontend e coerenza fra sorgente, ZIP e identità
  del bridge.

Comandi riproducibili:

```text
pnpm --filter @workspace/api-server run test:andrea10
pnpm --filter @workspace/api-server run test:berto-native
pnpm --filter @workspace/api-server run test:mt5-outbound
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/trading-ai-platform run typecheck
python scripts/check-mt5-bridge-release.py
```

Il runner di ricerca è `pnpm --filter @workspace/api-server run backtest:andrea10
<dataset.json> <data-split-UTC>`. Un array dei due strumenti avvia il portafoglio;
un singolo oggetto mantiene la compatibilità della ricerca mono-strumento.
Lo schema dati è in `andrea10/historical-types.ts`;
le evidenze di provenienza e costi devono essere verificate prima di attribuire
i risultati ad Axi. Monte Carlo non viene utilizzato.

Il rapporto della seconda fase, con disponibilità dati reali e metriche
esplicitamente non verificabili, è `ANDREA10-VALIDATION-2026-11-10.html`.

## Accettazione ancora richiesta

Acquisizione e verifica dello storico Axi, costi documentati, replay di
portafoglio fuori campione e verifica sul Windows reale. Nessuna di queste
attività autorizza automaticamente installazione, pubblicazione o invio DEMO:
sono necessarie le conferme dell'utente. Nel frattempo ANDREA10 rimane OFF.
