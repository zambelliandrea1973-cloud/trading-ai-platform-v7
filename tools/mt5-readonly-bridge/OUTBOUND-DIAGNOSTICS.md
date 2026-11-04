# Diagnostica outbound, senza modifiche operative

Preparata per distinguere attesa, elaborazione e consegna dei risultati.
Non cambia frequenza dei poll, numero di worker, ordine dei comandi, budget di
risposta, controlli sui prezzi, strategie, posizioni o autorizzazioni DEMO.
Non aggiunge reinvii dei risultati o degli ordini.

## Attivazione separata

La diagnostica è **disattivata per impostazione predefinita**. Nel bridge
aggiornato viene abilitata esclusivamente con l'argomento `--diagnostics`,
mantenendo gli altri argomenti di avvio già autorizzati. Non avviare una seconda
istanza del bridge. La preparazione del codice non aggiorna il PC, non modifica
l'avvio automatico e non autorizza aggiornamento, riavvio o pubblicazione.

I log rimangono sul PC in
`%LOCALAPPDATA%\VectorAI\MT5Bridge\diagnostics\outbound-timing.jsonl`.
Rotazione: 2 MiB per file, un file corrente e al massimo due copie precedenti.
Non sono inviati al server. Un problema di scrittura non deve interrompere il
bridge. I file si possono eliminare senza modificare associazione o ordini.

## Cosa registrano

Ogni riga JSON contiene sessione diagnostica, numero del ciclo, fase, orario UTC
e tempo relativo monotono. Il build ID identifica il codice locale, non il conto.
L'UUID del comando permette il confronto con i metadati del server; eventuali
identificativi non validi vengono sostituiti dal loro hash.

- `poll_started` e `poll_received`: inizio e ricezione della risposta HTTP.
- `command_received`: comando validato per endpoint, senza query o contenuto.
- `handle_started`, `handle_finished`: elaborazione sincrona di `service.handle`.
- `handle_skipped`: scadenza prima dell'esecuzione o percorso non consentito.
- `result_prepare_started`, `result_send_started`: preparazione e invio.
- `result_response_received`: ritorno della chiamata di invio del risultato.
- `result_confirmed`: **solo HTTP 200 con JSON `accepted: true`**.
- `result_unconfirmed`: risposta senza conferma esplicita; i 5xx restano incerti.
- `result_transport_failed`: errore del trasporto senza risposta ricevuta.
- `poll_failed`, `poll_finished`: conclusione del ciclo, anche se fallito.

La conferma riguarda l'accettazione della busta del risultato da parte del
server, **non il successo dell'operazione MT5 o l'esecuzione di un ordine**.
Il `result_status` distingue anche un errore MT5 consegnato correttamente.
401/409/410 non sono conferme. Un esito incerto non viene ritentato.

## Durate da confrontare

- `poll_received_to_handle_ms`: ricezione poll → inizio elaborazione.
- `handle_ms`: durata di `handle`, inclusa l'eventuale attesa interna di MT5.
- `result_preparation_ms`: preparazione del risultato, prima dell'invio HTTP.
- `result_http_ms`: invio del risultato → ritorno HTTP (anche errore).
- `handle_end_to_confirmation_ms`: fine elaborazione → conferma esplicita.
- `poll_cycle_ms`: intero ciclo sincrono.
- Sul poll successivo: `previous_poll_to_next_poll_ms` e
  `previous_finish_to_next_poll_ms`, per distinguere lavoro del ciclo da pause,
  controlli locali e backoff già esistenti.

Le durate usano un orologio monotono; l'UTC serve solo per correlare i record.
Non si cambia né si rinnova il timestamp dei prezzi. La misura include il
piccolo costo della diagnostica locale; non è una misura di sola CPU MT5.
Nessuna scomposizione dell'attesa del lock MT5 è stata aggiunta in questa fase.

Non vengono registrati token, device ID, conti, query, intenti d'ordine,
quotazioni, candele, risposte native o testo delle eccezioni.
Le righe sono correlate al **singolo comando**, anche se un poll ne restituisce
più di uno. Un ciclo fallito o un risultato non confermato non va interpretato
come un ordine non eseguito. Per il confronto server usare creazione, assegnazione
e completamento; `claimed_at` non prova la ricezione sul PC e `expires_at` può
essere aggiornato quando il server marca un timeout.

## Verifica senza collegamento reale

`python -m unittest discover -s tools/mt5-readonly-bridge -p 'test_*.py'`

I test usano trasporti e orologi fittizi. Dimostrano coerenza dei tempi, assenza
di dati sensibili e conservazione dei comportamenti, non il comportamento del
PC operativo o la risoluzione dei timeout Axi.
