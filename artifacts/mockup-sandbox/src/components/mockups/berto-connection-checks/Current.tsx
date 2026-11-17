import "./_group.css";

function Badge({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "positive" | "amber" | "neutral" | "teal" }) {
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

function SectionLabel({ children, aside }: { children: React.ReactNode; aside: React.ReactNode }) {
  return <div className="mb-3 flex items-center justify-between gap-3">
    <h2 className="text-sm font-bold text-foreground">{children}</h2>{aside}
  </div>;
}

function CurrentMt4() {
  const row = "flex justify-between gap-2";
  return <section className="panel p-5 md:p-6">
    <SectionLabel aside={<span className="flex flex-wrap items-center justify-end gap-2">
      <Badge tone="teal">NATIVO</Badge><Badge>BERTO 10 · MT4</Badge><Info />
    </span>}>
      Verifica connessione MT4 · BERTO 10
    </SectionLabel>
    <div className="mt-4 rounded-md border border-border bg-secondary/25 p-3">
      <Badge tone="positive">Bridge e conto Axi DEMO MT4 verificati</Badge>
      <p className="mt-2 text-xs text-muted-foreground">Verifica indipendente da MT5. Sola lettura: non avvia, modifica o ferma l’EA e non invia ordini.</p>
      <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
        <div className={row}><dt className="text-muted-foreground">Ultima verifica MT4</dt><dd className="mono text-right">17 nov 2026, 18:36</dd></div>
        <div className={row}><dt className="text-muted-foreground">Posizioni BERTO 10 riconosciute</dt><dd className="mono">—</dd></div>
        <div className={row}><dt className="text-muted-foreground">Trade BERTO 10 letti</dt><dd className="mono">—</dd></div>
        <div className={row}><dt className="text-muted-foreground">P&amp;L netto</dt><dd className="mono text-right">—</dd></div>
      </dl>
    </div>
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <button className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-xs font-bold text-primary-foreground">Verifica collegamento MT4</button>
      <p className="text-[11px] text-muted-foreground">La verifica usa solo l’identità Axi DEMO MT4 recente.</p>
    </div>
  </section>;
}

function CurrentMt5() {
  return <section className="panel p-5 md:p-6">
    <SectionLabel aside={<span className="flex items-center gap-2"><Badge>DIAGNOSTICA</Badge><Info /></span>}>
      Diagnostica sessione BERTO 1 · storico nativo MT5
    </SectionLabel>
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <button className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-4 text-xs font-bold text-primary-foreground">Analizza sessione MT5</button>
      <Info />
    </div>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <div className="rounded-md border border-border bg-background/35 p-3">
        <p className="eyebrow">Parametri approvati</p>
        <div className="mt-2"><Badge tone="positive">Entro i limiti approvati</Badge></div>
        <p className="mt-2 text-[11px] text-muted-foreground">Compatibile significa entro i limiti, non profittevole.</p>
      </div>
      <div className="rounded-md border border-border bg-background/35 p-3">
        <p className="eyebrow">Storico nativo · MT5</p>
        <div className="mt-2"><Badge tone="positive">Candele complete</Badge></div>
        <dl className="mt-2 space-y-1 text-xs">
          <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Copertura</dt><dd className="mono">242 / 242</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Min / Max nativi</dt><dd className="mono">7498 / 7614</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Ultima candela nativa</dt><dd className="mono">13 nov 2026, 19:31</dd></div>
        </dl>
      </div>
    </div>
    <dl className="mt-3 grid gap-2 rounded-md bg-secondary/25 p-3 text-xs sm:grid-cols-3">
      <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Sessione</dt><dd className="mono">2026-11-13</dd></div>
      <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Verificata il</dt><dd className="mono">13 nov 2026, 19:32</dd></div>
      <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Direzione</dt><dd className="mono">LONG</dd></div>
    </dl>
    <div className="mt-3">
      <h3 className="eyebrow mb-2">Livelli</h3>
      <ul className="space-y-2">
        <li className="rounded-md border border-border bg-background/35 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="mono text-sm">7583</span><Badge tone="positive">Tocco rilevato</Badge></div>
          <p className="mono mt-1 text-[11px] text-muted-foreground">Primo tocco storico: 13 nov 2026 · Storico: valido · Runtime: registrato</p>
        </li>
      </ul>
    </div>
  </section>;
}

export function Current() {
  return <main className="dark min-h-screen bg-background p-4 text-foreground md:p-6">
    <div className="mx-auto max-w-5xl space-y-5">
      <p className="rounded-md border border-primary/30 bg-primary/10 p-3 text-xs text-primary">Anteprima grafica · dati statici, nessuna connessione o ordine.</p>
      <CurrentMt4 />
      <CurrentMt5 />
    </div>
  </main>;
}
