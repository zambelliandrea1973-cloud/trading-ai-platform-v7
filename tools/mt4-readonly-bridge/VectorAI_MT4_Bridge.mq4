//+------------------------------------------------------------------+
//| VectorAI_MT4_Bridge.mq4                                          |
//| SOLA LETTURA: legge conto, prezzi, candele, posizioni e storico  |
//| e li scambia con il client locale tramite file nella cartella    |
//| comune di MetaTrader. Non contiene alcuna funzione di trading:   |
//| nessun invio, modifica o chiusura di ordini.                     |
//+------------------------------------------------------------------+
#property copyright "VECTOR / AI"
#property version   "1.04"
#property strict
#property description "Bridge MT4 in sola lettura per VECTOR / AI. Nessun ordine."

#define VAI_ROOT "VectorAI_MT4"
#define VAI_REQ  "VectorAI_MT4\\req\\"
#define VAI_RES  "VectorAI_MT4\\res\\"
#define VAI_VERSION "mt4-ea-1.0.4"
#define VAI_MAX_ROWS 6000
#define VAI_MAX_WATCH 32

string   g_watchSymbol[VAI_MAX_WATCH];
double   g_watchBid[VAI_MAX_WATCH];
double   g_watchAsk[VAI_MAX_WATCH];
long     g_watchChangeMs[VAI_MAX_WATCH];
int      g_watchCount = 0;
datetime g_lastGmtSecond = 0;
uint     g_tickAtSecond = 0;
long     g_lastStatusMs = 0;
uint     g_lastServiceTick = 0;

//--- PC clock in UTC with millisecond interpolation (TimeGMT has 1 s resolution).
long NowGmtMs()
  {
   datetime gmt = TimeGMT();
   uint tick = GetTickCount();
   if(gmt != g_lastGmtSecond)
     {
      g_lastGmtSecond = gmt;
      g_tickAtSecond = tick;
     }
   long within = (long)(tick - g_tickAtSecond);
   if(within < 0) within = 0;
   if(within > 999) within = 999;
   return (long)g_lastGmtSecond * 1000 + within;
  }

int OnInit()
  {
   FolderCreate(VAI_ROOT, FILE_COMMON);
   FolderCreate(VAI_ROOT + "\\req", FILE_COMMON);
   FolderCreate(VAI_ROOT + "\\res", FILE_COMMON);
   if(!EventSetMillisecondTimer(100))
      return(INIT_FAILED);
   WriteStatus();
   Print("VectorAI MT4 bridge avviato in SOLA LETTURA (", VAI_VERSION, ").");
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
  }

void ServiceCycle()
  {
   uint tick = GetTickCount();
   if(g_lastServiceTick != 0 && (uint)(tick - g_lastServiceTick) < 100)
      return;
   g_lastServiceTick = tick;
   long now = NowGmtMs();
   RefreshRates();
   UpdateWatchedQuotes(now);
   if(now - g_lastStatusMs >= 1000)
     {
      WriteStatus();
      g_lastStatusMs = now;
     }
   ProcessRequests(4);
  }

void OnTick()
  {
   ServiceCycle();
  }

void OnTimer()
  {
   ServiceCycle();
  }

//+------------------------------------------------------------------+
//| JSON helpers                                                     |
//+------------------------------------------------------------------+
string JsonEscape(string value)
  {
   string out = "";
   int length = StringLen(value);
   for(int i = 0; i < length; i++)
     {
      ushort c = StringGetCharacter(value, i);
      if(c == '"') out += "\\\"";
      else if(c == '\\') out += "\\\\";
      else if(c < 32 || c > 126) out += StringFormat("\\u%04x", c);
      else out += ShortToString(c);
     }
   return out;
  }

string Q(string value) { return "\"" + JsonEscape(value) + "\""; }
string B(bool value) { return value ? "true" : "false"; }
string N(double value, int digits) { return DoubleToString(value, digits); }

bool WriteAtomic(string finalName, string content)
  {
   string temporary = finalName + ".tmp";
   int handle = FileOpen(temporary, FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if(handle == INVALID_HANDLE) return false;
   FileWriteString(handle, content);
   FileClose(handle);
   return FileMove(temporary, FILE_COMMON, finalName, FILE_COMMON | FILE_REWRITE);
  }

//+------------------------------------------------------------------+
//| Terminal status (heartbeat)                                      |
//+------------------------------------------------------------------+
void WriteStatus()
  {
   string json = "{\"version\":" + Q(VAI_VERSION) +
                 ",\"gmtMs\":" + IntegerToString(NowGmtMs()) +
                 ",\"serverTime\":" + IntegerToString((long)TimeCurrent()) +
                 ",\"login\":" + Q(IntegerToString(AccountNumber())) +
                 ",\"server\":" + Q(AccountServer()) +
                 ",\"company\":" + Q(AccountCompany()) +
                 ",\"connected\":" + B(IsConnected()) +
                 ",\"demo\":" + B(IsDemo()) +
                 ",\"build\":" + IntegerToString(TerminalInfoInteger(TERMINAL_BUILD)) + "}";
   WriteAtomic(VAI_ROOT + "\\status.json", json);
  }

//+------------------------------------------------------------------+
//| Quote change tracking: the time a NEW bid/ask was first seen     |
//+------------------------------------------------------------------+
int WatchIndex(string symbol)
  {
   for(int i = 0; i < g_watchCount; i++)
      if(g_watchSymbol[i] == symbol) return i;
   return -1;
  }

void UpdateWatchedQuotes(long now)
  {
   for(int i = 0; i < g_watchCount; i++)
     {
      double bid = MarketInfo(g_watchSymbol[i], MODE_BID);
      double ask = MarketInfo(g_watchSymbol[i], MODE_ASK);
      if(bid <= 0 || ask <= 0) continue;
      if(bid != g_watchBid[i] || ask != g_watchAsk[i])
        {
         g_watchBid[i] = bid;
         g_watchAsk[i] = ask;
         g_watchChangeMs[i] = now;
        }
     }
  }

long WatchSymbol(string symbol)
  {
   int index = WatchIndex(symbol);
   if(index >= 0) return g_watchChangeMs[index];
   if(g_watchCount >= VAI_MAX_WATCH) return 0;
   g_watchSymbol[g_watchCount] = symbol;
   g_watchBid[g_watchCount] = MarketInfo(symbol, MODE_BID);
   g_watchAsk[g_watchCount] = MarketInfo(symbol, MODE_ASK);
   g_watchChangeMs[g_watchCount] = 0; // unknown until the next observed change
   g_watchCount++;
   return 0;
  }

//+------------------------------------------------------------------+
//| Request processing                                               |
//+------------------------------------------------------------------+
string g_keys[16];
string g_values[16];
int    g_pairs = 0;

string Param(string key)
  {
   for(int i = 0; i < g_pairs; i++)
      if(g_keys[i] == key) return g_values[i];
   return "";
  }

bool ReadRequest(string name)
  {
   g_pairs = 0;
   int handle = FileOpen(VAI_REQ + name, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if(handle == INVALID_HANDLE) return false;
   while(!FileIsEnding(handle) && g_pairs < 16)
     {
      string line = FileReadString(handle);
      // Accept both canonical CRLF and legacy Windows CRCRLF requests.
      StringTrimLeft(line);
      StringTrimRight(line);
      int split = StringFind(line, "=");
      if(split <= 0) continue;
      g_keys[g_pairs] = StringSubstr(line, 0, split);
      g_values[g_pairs] = StringSubstr(line, split + 1);
      g_pairs++;
     }
   FileClose(handle);
   return true;
  }

void ProcessRequests(int limit)
  {
   string name;
   long search = FileFindFirst(VAI_REQ + "*.req", name, FILE_COMMON);
   if(search == INVALID_HANDLE) return;
   string names[];
   int count = 0;
   do
     {
      ArrayResize(names, count + 1);
      names[count++] = name;
     }
   while(count < limit && FileFindNext(search, name));
   FileFindClose(search);
   for(int i = 0; i < count; i++)
     {
      string id = StringSubstr(names[i], 0, StringLen(names[i]) - 4);
      string body;
      if(!ReadRequest(names[i]))
         continue;
      FileDelete(VAI_REQ + names[i], FILE_COMMON);
      body = Handle(Param("op"));
      WriteAtomic(VAI_RES + id + ".json", body);
     }
  }

string Error(int status, string message)
  {
   return "{\"ok\":false,\"status\":" + IntegerToString(status) + ",\"error\":" + Q(message) + "}";
  }

string Handle(string op)
  {
   RefreshRates();
   if(op == "account") return OpAccount();
   if(op == "symbols") return OpSymbols();
   if(op == "quote") return OpQuote(Param("symbol"), false);
   if(op == "contract") return OpQuote(Param("symbol"), true);
   if(op == "rates") return OpRates();
   if(op == "positions") return OpOrders(false);
   if(op == "history") return OpOrders(true);
   return Error(400, "Operazione non consentita.");
  }

string OpAccount()
  {
   return "{\"ok\":true,\"login\":" + Q(IntegerToString(AccountNumber())) +
          ",\"server\":" + Q(AccountServer()) +
          ",\"company\":" + Q(AccountCompany()) +
          ",\"currency\":" + Q(AccountCurrency()) +
          ",\"balance\":" + N(AccountBalance(), 2) +
          ",\"equity\":" + N(AccountEquity(), 2) +
          ",\"margin\":" + N(AccountMargin(), 2) +
          ",\"freeMargin\":" + N(AccountFreeMargin(), 2) +
          ",\"connected\":" + B(IsConnected()) +
          ",\"demo\":" + B(IsDemo()) +
          ",\"gmtMs\":" + IntegerToString(NowGmtMs()) + "}";
  }

string OpSymbols()
  {
   string json = "{\"ok\":true,\"symbols\":[";
   int total = SymbolsTotal(false);
   for(int i = 0; i < total && i < VAI_MAX_ROWS; i++)
     {
      if(i > 0) json += ",";
      json += Q(SymbolName(i, false));
     }
   return json + "]}";
  }

string OpQuote(string symbol, bool contract)
  {
   if(symbol == "" || !SymbolSelect(symbol, true))
      return Error(404, "Simbolo MT4 non disponibile.");
   RefreshRates();
   double bid = MarketInfo(symbol, MODE_BID);
   double ask = MarketInfo(symbol, MODE_ASK);
   if(bid <= 0 || ask <= 0)
      return Error(503, "Prezzo MT4 non ancora disponibile.");
   int digits = (int)MarketInfo(symbol, MODE_DIGITS);
   long changed = WatchSymbol(symbol);
   string json = "{\"ok\":true,\"symbol\":" + Q(symbol) +
                 ",\"bid\":" + N(bid, digits) + ",\"ask\":" + N(ask, digits) +
                 ",\"digits\":" + IntegerToString(digits) +
                 ",\"point\":" + N(MarketInfo(symbol, MODE_POINT), 10) +
                 ",\"tickServerTime\":" + IntegerToString((long)MarketInfo(symbol, MODE_TIME)) +
                 ",\"changedGmtMs\":" + IntegerToString(changed) +
                 ",\"gmtMs\":" + IntegerToString(NowGmtMs());
   if(contract)
     {
      json += ",\"tickValue\":" + N(MarketInfo(symbol, MODE_TICKVALUE), 10) +
              ",\"tickSize\":" + N(MarketInfo(symbol, MODE_TICKSIZE), 10) +
              ",\"marginRequired\":" + N(MarketInfo(symbol, MODE_MARGINREQUIRED), 4) +
              ",\"minLot\":" + N(MarketInfo(symbol, MODE_MINLOT), 4) +
              ",\"lotStep\":" + N(MarketInfo(symbol, MODE_LOTSTEP), 4) +
              ",\"maxLot\":" + N(MarketInfo(symbol, MODE_MAXLOT), 4) +
              ",\"accountCurrency\":" + Q(AccountCurrency()) +
              ",\"login\":" + Q(IntegerToString(AccountNumber())) +
              ",\"demo\":" + B(IsDemo()) +
              ",\"connected\":" + B(IsConnected());
     }
   return json + "}";
  }

string OpRates()
  {
   string symbol = Param("symbol");
   int period = (int)StringToInteger(Param("period"));
   if(symbol == "" || period <= 0 || !SymbolSelect(symbol, true))
      return Error(404, "Simbolo o timeframe MT4 non disponibile.");
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   ResetLastError();
   int copied;
   string countText = Param("count");
   if(countText != "")
     {
      int count = (int)StringToInteger(countText);
      if(count <= 0 || count > VAI_MAX_ROWS) return Error(400, "Numero di candele non valido.");
      // Start at 1: bar 0 is still forming and is never returned.
      copied = CopyRates(symbol, period, 1, count, rates);
     }
   else
     {
      datetime from = (datetime)StringToInteger(Param("from"));
      datetime to = (datetime)StringToInteger(Param("to"));
      if(from <= 0 || to <= from) return Error(400, "Intervallo di candele non valido.");
      copied = CopyRates(symbol, period, from, to, rates);
     }
   int error = GetLastError();
   if(copied < 0)
      return Error(503, "Storico MT4 in caricamento o non disponibile (" + IntegerToString(error) + ").");
   datetime forming = iTime(symbol, period, 0);
   string json = "{\"ok\":true,\"symbol\":" + Q(symbol) + ",\"period\":" + IntegerToString(period) +
                 ",\"formingServerTime\":" + IntegerToString((long)forming) + ",\"bars\":[";
   int digits = (int)MarketInfo(symbol, MODE_DIGITS);
   bool first = true;
   for(int i = 0; i < copied && i < VAI_MAX_ROWS; i++)
     {
      if(rates[i].time >= forming) continue;
      if(!first) json += ",";
      first = false;
      json += "[" + IntegerToString((long)rates[i].time) + "," + N(rates[i].open, digits) + "," +
              N(rates[i].high, digits) + "," + N(rates[i].low, digits) + "," +
              N(rates[i].close, digits) + "," + IntegerToString(rates[i].tick_volume) + "]";
     }
   return json + "]}";
  }

string OpOrders(bool history)
  {
   datetime from = (datetime)StringToInteger(Param("from"));
   datetime to = (datetime)StringToInteger(Param("to"));
   int pool = history ? MODE_HISTORY : MODE_TRADES;
   int total = history ? OrdersHistoryTotal() : OrdersTotal();
   string json = "{\"ok\":true,\"login\":" + Q(IntegerToString(AccountNumber())) +
                 ",\"server\":" + Q(AccountServer()) +
                 ",\"company\":" + Q(AccountCompany()) +
                 ",\"currency\":" + Q(AccountCurrency()) +
                 ",\"connected\":" + B(IsConnected()) +
                 ",\"demo\":" + B(IsDemo()) + ",\"orders\":[";
   bool first = true;
   int rows = 0;
   int matchingOrders = 0;
   for(int i = 0; i < total; i++)
     {
      if(!OrderSelect(i, SELECT_BY_POS, pool)) continue;
      int type = OrderType();
      if(type != OP_BUY && type != OP_SELL) continue;
      if(history && ((from > 0 && OrderCloseTime() < from) || (to > 0 && OrderCloseTime() > to))) continue;
      matchingOrders++;
      if(rows >= VAI_MAX_ROWS) continue;
      int digits = (int)MarketInfo(OrderSymbol(), MODE_DIGITS);
      if(digits <= 0) digits = 5;
      if(!first) json += ",";
      first = false;
      rows++;
      json += "{\"ticket\":" + Q(IntegerToString(OrderTicket())) +
              ",\"symbol\":" + Q(OrderSymbol()) +
              ",\"side\":" + Q(type == OP_BUY ? "buy" : "sell") +
              ",\"volume\":" + N(OrderLots(), 2) +
              ",\"openPrice\":" + N(OrderOpenPrice(), digits) +
              ",\"stopLoss\":" + N(OrderStopLoss(), digits) +
              ",\"takeProfit\":" + N(OrderTakeProfit(), digits) +
              ",\"openServerTime\":" + IntegerToString((long)OrderOpenTime()) +
              ",\"closeServerTime\":" + IntegerToString((long)OrderCloseTime()) +
              ",\"closePrice\":" + N(OrderClosePrice(), digits) +
              ",\"magic\":" + IntegerToString(OrderMagicNumber()) +
              ",\"comment\":" + Q(OrderComment()) +
              ",\"profit\":" + N(OrderProfit(), 2) +
              ",\"swap\":" + N(OrderSwap(), 2) +
              ",\"commission\":" + N(OrderCommission(), 2) + "}";
     }
   // Count every matching row even after the response cap so callers can
   // distinguish a complete period from a silently truncated one.
   if(history)
     {
      return json + "],\"complete\":" + B(matchingOrders <= VAI_MAX_ROWS) +
             ",\"total\":" + IntegerToString(matchingOrders) + "}";
     }
   return json + "]}";
  }
//+------------------------------------------------------------------+
