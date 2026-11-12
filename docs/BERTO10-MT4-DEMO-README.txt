RESPINTA STOP + ROTTURA 15 v1.20 — PACCHETTO DI PREPARAZIONE MT4 DEMO

CONTENUTO
- RespintaStop_Rottura15_QQQ_SP500_v120.mq4: sorgente originale, non modificato.
- Guida_Bot_RespintaStop_Rottura15_v120.pdf: guida originale, non modificata.
- Registro-demo.csv: modello vuoto per raccogliere gli eventi verificati.

STATO
Questo pacchetto NON contiene un EX4 compilato e NON è stato installato.
In questo ambiente non è disponibile MetaEditor MT4 né un compilatore MQL4.
Il sorgente e il PDF sono stati analizzati staticamente, ma ciò non equivale
a compilazione, esecuzione, connessione Axi o prova degli ordini.

PROTEZIONE LIVE
Il sorgente dichiara "SOLO DEMO" nell'intestazione, ma non contiene un controllo
che rifiuti tecnicamente un conto reale. Non avviare questo EA in LIVE. Prima
dell'installazione verificare che il terminale MT4 sia collegato al conto Axi
DEMO desiderato, non a un conto reale. Nessun ordine è stato inviato durante
questa preparazione.

INSTALLAZIONE (DA FARE NEL TERMINALE MT4 DEMO, DOPO AVER VERIFICATO IL CONTO)
1. MT4: File > Apri cartella dati.
2. Copiare il file .mq4 in MQL4\Experts.
3. Aprire MetaEditor (F4), aprire il file e compilare (F7).
   Non proseguire se compaiono errori. Conservare testo degli errori/avvisi.
4. Prima di avviare, verificare nuovamente nome server e indicazione DEMO.
   Non selezionare un conto LIVE.
5. Abilitare in MT4 WebRequest solo per i domini richiesti dalla fonte QQQ:
   https://query1.finance.yahoo.com
   https://stooq.com
   https://www.alphavantage.co
   La fonte predefinita nel codice è Yahoo Finance (DataSource=0).
6. Aprire un grafico US500 Axi M1 dedicato e collegare l'EA. Lasciare i parametri
   originali: non applicare i valori se il conto/simbolo non è stato verificato.
7. Confermare che il pulsante/indicatore Trading automatico sia abilitato solo
   sul terminale DEMO e controllare il Journal e la scheda Experts.
8. Fermare l'EA e non proseguire se il conto non è chiaramente DEMO, i dati QQQ
   non sono verificati, lo spread è fuori limite, o compaiono errori di ordini,
   stop o permessi. Le posizioni aperte richiedono supervisione.

REQUISITI DELLA GUIDA
- Grafico US500 M1 dedicato, storico M1 dalle 00:00, storico H1, almeno 100.000
  barre.
- MT4 connesso dalle 08:00 alle 22:00 ora italiana; verificare anche l'ora
  server e i cambi DST Europa/USA.
- Calendario nel file copre le date indicate nel 2026–2027; non presumere che
  copra periodi successivi.
- Il codice usa la stessa magic number 260947 per questo EA. Non installare una
  seconda copia v1.20 sul medesimo conto/simbolo senza controllare gli ordini
  esistenti. Non accoppiare con le versioni incompatibili elencate nella guida.

LIMITI E RISCHI NOTI DAL CODICE
- Un primo rifiuto di ingresso Rottura può causare un secondo invio senza stop
  iniziale; se eseguito, il codice prova ad aggiungere lo stop. Il documento
  non garantisce che lo stop venga applicato. Controllare la posizione subito.
- L'autore non dichiara il codice compilato; il PDF dice di verificare la
  compilazione e inviare il testo esatto se fallisce.
- Ordini rifiutati vengono normalmente ritentati dopo 60 secondi; download QQQ
  dopo 15 minuti (60 minuti per Alpha Vantage).
- Perdita di connettività: SL/TP già accettati dal server restano operativi;
  gestione trailing, nuove entrate e chiusure locali possono essere ritardate.
- Lotto minimo può portare il rischio stimato sino al doppio del budget
  percentuale; il codice non limita il rischio totale aggregato del conto.
- I risultati/backtest riportati nel PDF non sono stati verificati qui e non
  costituiscono prova di redditività futura.

REGISTRAZIONE
Salvare i log originali da File > Apri cartella dati > MQL4\Logs e MQL4\Experts.
Usare Registro-demo.csv per annotare timestamp, livello, segnale, ticket,
retcode/messaggio, lotto, prezzi richiesto/eseguito, spread, SL/TP, costi e
risultato. Non inserire password, numero conto o credenziali.

Prima di considerare il bot pronto all'uso, ottenere una compilazione MT4 con
zero errori, controllare gli avvisi, verificare DEMO e simbolo Axi, quindi
collaudare ogni regola senza assumere che questo pacchetto sia già funzionante.
