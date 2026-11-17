import "./_group.css";

type Summary = {
  number: number;
  symbol: string;
  channel: string;
  status: string;
  capital: number | null;
  equity: number | null;
  realized: number | null;
  openPnl: number | null;
  closed: number | null;
  open: number | null;
  margin: number | null;
};

const samples: Summary[] = [
  { number: 1, symbol: "US500", channel: "Axi DEMO · MT5", status: "In attesa", capital: 5000, equity: 5000, realized: 0, openPnl: 0, closed: 0, open: 0, margin: 0 },
  { number: 2, symbol: "US500", channel: "PAPER · interno", status: "Abilitato", capital: 5000, equity: 5074.51, realized: 74.51, openPnl: 0, closed: 13, open: 0, margin: 0 },
  { number: 3, symbol: "DAX", channel: "PAPER · interno", status: "Abilitato", capital: 5000, equity: 5137.87, realized: 137.87, openPnl: 0, closed: 13, open: 0, margin: 0 },
  { number: 4, symbol: "US500", channel: "PAPER · interno", status: "Abilitato", capital: 5000, equity: 5054.38, realized: 54.38, openPnl: 0, closed: 6, open: 0, margin: 0 },
  { number: 5, symbol: "GBPUSD", channel: "PAPER · interno", status: "Abilitato", capital: 5000, equity: 4974.68, realized: -25.32, openPnl: 0, closed: 5, open: 0, margin: 0 },
  { number: 6, symbol: "NASDAQ", channel: "PAPER · interno", status: "Abilitato", capital: 5000, equity: 5000, realized: 0, openPnl: 0, closed: 0, open: 0, margin: 0 },
  { number: 7, symbol: "US100", channel: "PAPER · interno", status: "Abilitato", capital: 5000, equity: 5046.16, realized: 46.16, openPnl: 0, closed: 10, open: 0, margin: 0 },
  { number: 8, symbol: "US500", channel: "PAPER · interno", status: "In attesa", capital: 5000, equity: 5000, realized: 0, openPnl: 0, closed: 0, open: 0, margin: 0 },
  { number: 9, symbol: "US500", channel: "PAPER · interno", status: "In attesa", capital: 5000, equity: 5000, realized: 0, openPnl: 0, closed: 0, open: 0, margin: 0 },
  { number: 10, symbol: "US500", channel: "MT4 · DEMO Axi", status: "Attivo", capital: null, equity: null, realized: null, openPnl: null, closed: null, open: null, margin: null },
];

function money(value: number | null) {
  return value === null ? "—" : `${value < 0 ? "−" : ""}${Math.abs(value).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;
}

function Metric({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return <div className="min-w-0 rounded-md border border-border bg-background/45 p-3">
    <dt className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</dt>
    <dd className={`mono mt-1 break-words text-sm font-semibold text-foreground ${tone}`}>{value}</dd>
  </div>;
}

function Status({ status }: { status: string }) {
  const enabled = status === "Abilitato" || status === "Attivo";
  return <span className={`rounded-full border px-2 py-1 text-[9px] font-bold uppercase tracking-wide ${enabled ? "border-accent/35 bg-accent/10 text-accent" : "border-primary/35 bg-primary/10 text-primary"}`}>
    {status}
  </span>;
}

function Card({ item }: { item: Summary }) {
  const pnlTone = item.realized == null ? "text-muted-foreground" : item.realized >= 0 ? "text-accent" : "text-destructive";
  return <article className="rounded-lg border border-border bg-card/55 p-3 sm:p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="mono text-sm font-bold text-foreground">BERTO {item.number}</h3>
        <p className="mt-0.5 text-[10px] text-muted-foreground">{item.symbol} · {item.channel}</p>
      </div>
      <Status status={item.status} />
    </div>
    <dl className="mt-3 grid grid-cols-2 gap-2">
      <Metric label="Capitale iniziale" value={money(item.capital)} />
      <Metric label="Equity" value={money(item.equity)} />
      <Metric label="P/L realizzato" value={money(item.realized)} tone={pnlTone} />
      <Metric label="P/L aperto" value={money(item.openPnl)} />
      <Metric label="Trade chiusi" value={item.closed == null ? "—" : String(item.closed)} />
    </dl>
    <div className="mt-2 border-t border-border/60 pt-2">
      <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
        <div>
          <dt className="text-[9px] uppercase tracking-wider text-muted-foreground">Posizioni aperte</dt>
          <dd className="mono text-xs text-foreground">{item.open == null ? "—" : item.open}</dd>
          <span className="block text-[10px] text-muted-foreground">{item.open === 0 ? "Nessuna posizione aperta" : item.open == null ? "Dato non disponibile" : "Posizione aperta"}</span>
        </div>
        <div>
          <dt className="text-[9px] uppercase tracking-wider text-muted-foreground">Margine</dt>
          <dd className="mono text-xs text-foreground">{money(item.margin)}</dd>
        </div>
      </dl>
    </div>
    <p className="mt-2 text-[10px] text-muted-foreground">Ultimo aggiornamento: non disponibile</p>
  </article>;
}

export function Current() {
  return <main className="dark min-h-screen bg-background p-4 text-foreground sm:p-6">
    <div className="mx-auto max-w-[1500px]">
      <header className="mb-4 rounded-lg border border-border bg-card/55 p-4">
        <p className="eyebrow">Vista attuale · riepilogo</p>
        <h1 className="mt-1 text-xl font-bold">Performance BERTO</h1>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">Esempio visivo con valori dimostrativi. La schermata attuale mostra capitale, equity, P/L, trade chiusi e margine, ma non apre direttamente grafico o riepilogo per periodo.</p>
      </header>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {samples.map(item => <Card key={`${item.number}-${item.channel}`} item={item} />)}
      </div>
    </div>
  </main>;
}
