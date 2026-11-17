import "./_group.css";

type Tone = "positive" | "amber" | "neutral" | "teal";
function Badge({ children, tone = "neutral" }: { children: React.ReactNode; tone?: Tone }) {
  const colors = {
    positive: "border-accent/30 bg-accent/10 text-accent",
    amber: "border-primary/30 bg-primary/10 text-primary",
    neutral: "border-border bg-secondary text-muted-foreground",
    teal: "border-sky-400/30 bg-sky-400/10 text-sky-300",
  };
  return <span className={`inline-flex items-center rounded-full border px-2 py-1 mono text-[9px] uppercase tracking-wider ${colors[tone]}`}>{children}</span>;
}

function Info() {
  return <button type="button" className="rounded-full border border-border px-2 py-1 text-[10px] text-muted-foreground">Info</button>;
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="rounded-md border border-border bg-background/35 p-3">
    <p className="eyebrow">{label}</p>
    <p className="mono mt-2 text-sm text-foreground">{value}</p>
    {detail && <p className="mt-1 text-[11px] text-muted-foreground">{detail}</p>}
  </div>;
}

function VerificationCard({
  title, bot, result, tone, checkedAt, description, children, action, scope,
}: {
  title: string; bot: string; result: string; tone: Tone; checkedAt: string;
  description: string; children: React.ReactNode; action: string; scope: string;
}) {
  return <section className="panel p-5 md:p-6">
    <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
      <h2 className="text-sm font-bold text-foreground">{title}</h2>
      <span className="flex flex-wrap items-center gap-2">
        <Badge tone="teal">NATIVO DEMO</Badge><Badge>{bot}</Badge><Info />
      </span>
    </div>
    <div className="rounded-md border border-border bg-secondary/25 p-3" aria-live="polite">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow">Esito della verifica</p>
          <div className="mt-2"><Badge tone={tone}>{result}</Badge></div>
          <p className="mt-2 text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="min-w-36 text-left sm:text-right">
          <p className="eyebrow">Ultimo controllo</p>
          <p className="mono mt-2 text-xs text-foreground">{checkedAt}</p>
        </div>
      </div>
    </div>
    <div className="mt-3 grid gap-2 sm:grid-cols-2">{children}</div>
    <div className="mt-4 flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
      <button className="inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-md bg-primary px-4 text-xs font-bold text-primary-foreground">{action}</button>
      <p className="max-w-2xl text-[11px] leading-relaxed text-muted-foreground">{scope}</p>
    </div>
  </section>;
}

function Mt4() {
  return <VerificationCard
    title="Verifica connessione MT4 · BERTO 10"
    bot="BERTO 10 · MT4"
    result="Bridge e conto Axi DEMO MT4 verificati"
    tone="positive"
    checkedAt="17 nov 2026, 18:36"
    description="Collegamento MT4 verificato in sola lettura. Non avvia né modifica l’EA e non invia ordini."
    action="Verifica collegamento MT4"
    scope="Verifica indipendente da MT5. Sono mostrati solo i dati letti dal conto Axi DEMO MT4."
  >
    <Metric label="Posizioni BERTO 10 riconosciute" value="—" />
    <Metric label="Trade BERTO 10 letti" value="—" />
    <Metric label="P&L netto" value="—" />
    <Metric label="Piattaforma" value="MT4 · Axi DEMO" />
  </VerificationCard>;
}

function Mt5() {
  return <VerificationCard
    title="Diagnostica sessione BERTO 1 · storico nativo MT5"
    bot="BERTO 1 · MT5"
    result="Candele complete · parametri entro i limiti"
    tone="positive"
    checkedAt="13 nov 2026, 19:32"
    description="Verifica diagnostica dello storico MT5; non rappresenta ordini né risultati di trading."
    action="Analizza sessione MT5"
    scope="La verifica legge lo storico MT5 e salva un report; non invia, modifica o chiude ordini."
  >
    <Metric label="Parametri approvati" value="Entro i limiti" detail="Compatibile non significa profittevole." />
    <Metric label="Copertura storico nativo" value="242 / 242" detail="Min / Max: 7498 / 7614" />
    <Metric label="Ultima candela nativa" value="13 nov 2026, 19:31" />
    <Metric label="Sessione · direzione" value="2026-11-13 · LONG" />
    <div className="rounded-md border border-border bg-background/35 p-3 sm:col-span-2">
      <p className="eyebrow">Livelli · primo tocco storico</p>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="mono text-sm">7583</span><Badge tone="positive">Tocco rilevato · coerente</Badge>
      </div>
    </div>
  </VerificationCard>;
}

export function Aligned() {
  return <main className="dark min-h-screen bg-background p-4 text-foreground md:p-6">
    <div className="mx-auto max-w-5xl space-y-5">
      <p className="rounded-md border border-primary/30 bg-primary/10 p-3 text-xs text-primary">Anteprima grafica · dati statici, nessuna connessione o ordine.</p>
      <Mt4 />
      <Mt5 />
    </div>
  </main>;
}
