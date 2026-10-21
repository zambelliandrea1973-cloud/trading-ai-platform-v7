import { useMemo, useState } from "react";
import "./_group.css";
import "./monthly-comparison.css";

type Method = {
  number: number;
  name: string;
  symbol: string;
  operating: "Attivo" | "In pausa";
  openPositions: number;
  openPnl: number;
  trades: number;
  realized: number;
};

type PeriodData = {
  month: string;
  methods: Method[];
};

const methodNames = [
  ["Golden Setup", "US500"],
  ["Breakout QQQ", "US500"],
  ["DAX 09–10", "GER40"],
  ["Fade QQQ", "US500"],
  ["GBPUSD Asia", "GBPUSD"],
  ["NASDAQ Asia", "NAS100"],
  ["Straddle QQQ", "US500"],
  ["USDJPY Daily", "USDJPY"],
] as const;

// Esempio illustrativo: capitale totale distribuito equamente tra otto metodi.
const TOTAL_VIRTUAL_CAPITAL = 10_000;
const LOGIC_COUNT = 8;
const CAPITAL_PER_METHOD = TOTAL_VIRTUAL_CAPITAL / LOGIC_COUNT;
// Quota unitaria comune esemplificativa: 10% del budget di ciascuna logica.
const INVESTMENT_PER_TRADE = CAPITAL_PER_METHOD * 0.1;
const periods: PeriodData[] = [
  {
    month: "Aprile 2025",
    methods: [
      { number: 1, name: methodNames[0][0], symbol: methodNames[0][1], operating: "Attivo", openPositions: 1, openPnl: 36.4, trades: 12, realized: 184.2 },
      { number: 2, name: methodNames[1][0], symbol: methodNames[1][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 9, realized: 96.7 },
      { number: 3, name: methodNames[2][0], symbol: methodNames[2][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 14, realized: -42.8 },
      { number: 4, name: methodNames[3][0], symbol: methodNames[3][1], operating: "Attivo", openPositions: 1, openPnl: -18.6, trades: 8, realized: 72.5 },
      { number: 5, name: methodNames[4][0], symbol: methodNames[4][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 11, realized: 28.4 },
      { number: 6, name: methodNames[5][0], symbol: methodNames[5][1], operating: "Attivo", openPositions: 2, openPnl: 24.1, trades: 16, realized: 131.6 },
      { number: 7, name: methodNames[6][0], symbol: methodNames[6][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 6, realized: -67.3 },
      { number: 8, name: methodNames[7][0], symbol: methodNames[7][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 10, realized: 54.9 },
    ],
  },
  {
    month: "Marzo 2025",
    methods: [
      { number: 1, name: methodNames[0][0], symbol: methodNames[0][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 15, realized: 126.8 },
      { number: 2, name: methodNames[1][0], symbol: methodNames[1][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 10, realized: -34.5 },
      { number: 3, name: methodNames[2][0], symbol: methodNames[2][1], operating: "Attivo", openPositions: 1, openPnl: 21.3, trades: 12, realized: 88.6 },
      { number: 4, name: methodNames[3][0], symbol: methodNames[3][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 13, realized: -16.2 },
      { number: 5, name: methodNames[4][0], symbol: methodNames[4][1], operating: "Attivo", openPositions: 1, openPnl: -8.9, trades: 9, realized: 61.4 },
      { number: 6, name: methodNames[5][0], symbol: methodNames[5][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 18, realized: 103.7 },
      { number: 7, name: methodNames[6][0], symbol: methodNames[6][1], operating: "Attivo", openPositions: 1, openPnl: 14.2, trades: 7, realized: 42.6 },
      { number: 8, name: methodNames[7][0], symbol: methodNames[7][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 11, realized: -28.1 },
    ],
  },
  {
    month: "Febbraio 2025",
    methods: [
      { number: 1, name: methodNames[0][0], symbol: methodNames[0][1], operating: "Attivo", openPositions: 1, openPnl: 17.8, trades: 10, realized: 94.6 },
      { number: 2, name: methodNames[1][0], symbol: methodNames[1][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 12, realized: 145.2 },
      { number: 3, name: methodNames[2][0], symbol: methodNames[2][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 9, realized: -21.7 },
      { number: 4, name: methodNames[3][0], symbol: methodNames[3][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 5, realized: 33.8 },
      { number: 5, name: methodNames[4][0], symbol: methodNames[4][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 14, realized: 72.1 },
      { number: 6, name: methodNames[5][0], symbol: methodNames[5][1], operating: "Attivo", openPositions: 1, openPnl: -12.5, trades: 13, realized: 48.3 },
      { number: 7, name: methodNames[6][0], symbol: methodNames[6][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 8, realized: -55.6 },
      { number: 8, name: methodNames[7][0], symbol: methodNames[7][1], operating: "Attivo", openPositions: 1, openPnl: 9.6, trades: 7, realized: 24.5 },
    ],
  },
];

const lifetime: Method[] = [
  { number: 1, name: methodNames[0][0], symbol: methodNames[0][1], operating: "Attivo", openPositions: 1, openPnl: 36.4, trades: 128, realized: 1268.4 },
  { number: 2, name: methodNames[1][0], symbol: methodNames[1][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 104, realized: 714.8 },
  { number: 3, name: methodNames[2][0], symbol: methodNames[2][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 96, realized: 286.5 },
  { number: 4, name: methodNames[3][0], symbol: methodNames[3][1], operating: "Attivo", openPositions: 1, openPnl: -18.6, trades: 87, realized: -142.7 },
  { number: 5, name: methodNames[4][0], symbol: methodNames[4][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 113, realized: 592.3 },
  { number: 6, name: methodNames[5][0], symbol: methodNames[5][1], operating: "Attivo", openPositions: 2, openPnl: 24.1, trades: 142, realized: 936.2 },
  { number: 7, name: methodNames[6][0], symbol: methodNames[6][1], operating: "In pausa", openPositions: 0, openPnl: 0, trades: 69, realized: -318.4 },
  { number: 8, name: methodNames[7][0], symbol: methodNames[7][1], operating: "Attivo", openPositions: 0, openPnl: 0, trades: 91, realized: 408.6 },
];

const money = (value: number) =>
  `${value < 0 ? "−" : ""}€ ${Math.abs(value).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// "Attivo" describes an open trade, not merely an enabled simulation.
const tradingState = (method: Method) => method.openPositions > 0
  ? "Attivo"
  : method.operating === "In pausa" ? "In pausa" : "In attesa di segnale";

export function MonthlyComparison() {
  const [month, setMonth] = useState(periods[0].month);
  const [scope, setScope] = useState<"month" | "lifetime">("month");
  const [selected, setSelected] = useState(1);
  const activePeriod = periods.find((period) => period.month === month) ?? periods[0];
  const methods = scope === "month" ? activePeriod.methods : lifetime;
  const selectedMethod = useMemo(() => methods.find((method) => method.number === selected) ?? methods[0], [methods, selected]);

  return (
    <main className="berto-monthly">
      <div className="berto-monthly__topline">
        <div className="berto-monthly__brand"><span className="berto-monthly__mark">B&amp;Z</span><span>TRADING DESK</span><i /></div>
        <span className="berto-monthly__workspace">BERTO <b>•</b> METODI GUIDA</span>
      </div>

      <div className="berto-monthly__warning" role="note" aria-label="Avvertenza dati illustrativi">
        <span className="berto-monthly__warning-dot" />
        <strong>ANTEPRIMA · DATI ILLUSTRATIVI — NON RISULTATI REALI</strong>
        <span>Valori d’esempio, non collegati a broker o conto.</span>
      </div>

      <header className="berto-monthly__header">
        <div>
          <div className="berto-monthly__eyebrow">CONFRONTO METODI <span>/</span> 01—08</div>
          <h1>Risultati <em>{scope === "month" ? "mensili" : "complessivi"}</em></h1>
          <p>Otto metodi a confronto. Attivo significa un’operazione aperta, gestita secondo le regole del metodo.</p>
        </div>
        <div className="berto-monthly__controls">
          <label htmlFor="berto-period">PERIODO</label>
          <select id="berto-period" value={month} onChange={(event) => setMonth(event.target.value)}>
            {periods.map((period) => <option key={period.month} value={period.month}>{period.month}</option>)}
          </select>
          <div className="berto-monthly__switch" role="group" aria-label="Intervallo confronto">
            <button type="button" className={scope === "month" ? "is-active" : ""} onClick={() => setScope("month")}>Mese</button>
            <button type="button" className={scope === "lifetime" ? "is-active" : ""} onClick={() => setScope("lifetime")}>Dalla partenza</button>
          </div>
        </div>
      </header>

      <section className="berto-monthly__basis" aria-label="Base di confronto">
        <div className="berto-monthly__basis-icon">€</div>
          <div><span>CAPITALE TOTALE CONDIVISO</span><strong>{money(TOTAL_VIRTUAL_CAPITAL)}&nbsp; EUR</strong></div>
          <p>{money(TOTAL_VIRTUAL_CAPITAL)} ÷ {LOGIC_COUNT} logiche = <strong>{money(CAPITAL_PER_METHOD)} per BERTO</strong> · Ogni operazione: <strong>{money(INVESTMENT_PER_TRADE)} uguali</strong></p>
          <span className="berto-monthly__basis-tag">QUOTE EQUILIBRATE</span>
      </section>

      <section className="berto-monthly__table-wrap" aria-label="Confronto risultati BERTO">
        <div className="berto-monthly__table-head">
          <div><span className="berto-monthly__eyebrow">TUTTI I METODI</span><span className="berto-monthly__row-count">08</span></div>
          <span className="berto-monthly__scroll-hint">SCORRI PER VEDERE TUTTE LE COLONNE <span>→</span></span>
        </div>
        <div className="berto-monthly__scroll">
          {/* Struttura tabellare adattata dalla Current estratta: righe selezionabili, metodo e metriche in colonne esplicite. */}
          <table className="berto-monthly__table">
            <thead>
              <tr>
                <th className="method-col">METODO</th>
                <th>STATO TRADING</th>
                <th>POSIZIONI APERTE</th>
                <th className="numeric">INVESTIMENTO / TRADE</th>
                <th className="numeric">{scope === "month" ? "TRADE NEL MESE" : "TRADE TOTALI"}</th>
                <th className="numeric">RISULTATO CHIUSO</th>
                <th className="numeric">RENDIMENTO¹</th>
              </tr>
            </thead>
            <tbody>
              {methods.map((method) => {
                const returnPct = method.realized / CAPITAL_PER_METHOD * 100;
                const isSelected = selected === method.number;
                return (
                  <tr key={method.number} className={isSelected ? "is-selected" : ""} onClick={() => setSelected(method.number)} aria-selected={isSelected}>
                    <td className="method-col">
                      <div className="berto-monthly__method">
                        <span className="berto-monthly__number">{String(method.number).padStart(2, "0")}</span>
                        <span className="berto-monthly__method-name"><strong>BERTO {method.number}</strong><span>{method.name}</span></span>
                        <span className="berto-monthly__symbol">{method.symbol}</span>
                      </div>
                    </td>
                    <td>
                      <span className={`berto-monthly__state ${method.openPositions > 0 ? "is-on" : method.operating === "In pausa" ? "is-paused" : "is-waiting"}`}>
                        <i />{tradingState(method)}
                      </span>
                      <span className="berto-monthly__mode">{method.number === 1 ? "Axi · DEMO" : "Simulazione interna"}</span>
                    </td>
                    <td>
                      {method.openPositions > 0
                        ? <><span className="berto-monthly__open-count">{method.openPositions} {method.openPositions === 1 ? "posizione" : "posizioni"}</span><span className="berto-monthly__open-pnl">Impegno: {money(INVESTMENT_PER_TRADE * method.openPositions)}</span><span className={`berto-monthly__open-pnl ${method.openPnl < 0 ? "is-negative" : ""}`}>PnL aperto {money(method.openPnl)}</span></>
                        : <><span className="berto-monthly__no-open">Nessuna</span><span className="berto-monthly__open-pnl">PnL aperto {money(0)}</span></>}
                    </td>
                    <td className="numeric berto-monthly__mono">{money(INVESTMENT_PER_TRADE)}<span className="berto-monthly__open-pnl">uguale per tutti</span></td>
                    <td className="numeric berto-monthly__mono">{method.trades}</td>
                    <td className={`numeric berto-monthly__mono ${method.realized < 0 ? "is-negative" : "is-positive"}`}>{money(method.realized)}</td>
                    <td className={`numeric berto-monthly__return ${returnPct < 0 ? "is-negative" : ""}`}><strong>{returnPct > 0 ? "+" : ""}{returnPct.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%</strong><span>su {money(CAPITAL_PER_METHOD)}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="berto-monthly__detail">
          <span className="berto-monthly__detail-mark">↳</span>
          <div><strong>BERTO {selectedMethod.number} · {selectedMethod.name}</strong><p>{selectedMethod.number === 1 ? "Modalità reale del metodo: conto Axi DEMO. I dati mostrati restano esclusivamente illustrativi." : "Metodo in simulazione interna; non invia ordini a un broker."}</p></div>
          <div className="berto-monthly__detail-stat"><span>PERIODO MOSTRATO</span><strong>{scope === "month" ? activePeriod.month : "Dalla partenza"}</strong></div>
          <div className="berto-monthly__detail-stat"><span>STATO TRADING</span><strong>{tradingState(selectedMethod)}</strong></div>
        </div>
      </section>

      <footer className="berto-monthly__footnotes">
        <p><b>¹ Rendimento illustrativo.</b> Risultato realizzato sulle sole operazioni chiuse, diviso per la quota virtuale di {money(CAPITAL_PER_METHOD)} assegnata a quel BERTO. Il capitale complessivo di {money(TOTAL_VIRTUAL_CAPITAL)} si divide equamente fra {LOGIC_COUNT} logiche. L'investimento mostrato per ogni singola operazione è {money(INVESTMENT_PER_TRADE)} per tutti (ipotesi esemplificativa del 10% della quota; parametro da confermare). Lo stesso importo investito non implica lo stesso rischio: ogni stop segue la guida assegnata e la perdita potenziale può variare. Il PnL aperto resta separato.</p>
        <p>BERTO 1 usa Axi DEMO; BERTO 2–8 simulano acquisti e vendite sui dati reali dei rispettivi strumenti, recuperati tramite lo stesso bridge DEMO. “Attivo” indica una posizione aperta; “In attesa di segnale” indica il metodo acceso senza posizioni. Senza prezzi verificati il metodo resta in attesa dei dati, senza inventarli. <span>Questa anteprima usa soltanto dati illustrativi, non risultati reali.</span></p>
      </footer>
      <div className="berto-monthly__bottomline"><span>B&amp;Z · CONTROLLO METODI</span><span>ANTEPRIMA STATICA · EUR</span></div>
    </main>
  );
}
