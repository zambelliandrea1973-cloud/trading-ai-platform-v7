import { useMemo, useState } from "react";
import "./_group.css";

type Channel = "Axi DEMO" | "PAPER";
type Bot = {
  key: string;
  name: string;
  symbol: string;
  platform: string;
  channel: Channel;
  state: "Attivo" | "In attesa" | "Disattivato" | "Non verificabile";
  connection: "Connesso" | "Feed attivo" | "In attesa" | "Dato non disponibile";
  positions: number | null;
  closed: number | null;
  openPnl: number | null;
  monthly: number | null;
  annual: number | null;
};

const bots: Bot[] = [
  { key: "berto-1-demo", name: "BERTO 1", symbol: "US500", platform: "MetaTrader 5", channel: "Axi DEMO", state: "In attesa", connection: "Connesso", positions: 1, closed: 28, openPnl: 18.42, monthly: 126.84, annual: 418.26 },
  { key: "berto-1-paper", name: "BERTO 1", symbol: "US500", platform: "Simulazione interna", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 4, openPnl: 0, monthly: 32.15, annual: 94.72 },
  { key: "berto-2-paper", name: "BERTO 2", symbol: "US500", platform: "Simulazione interna", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 13, openPnl: 0, monthly: 74.51, annual: 312.08 },
  { key: "berto-3-paper", name: "BERTO 3", symbol: "DAX", platform: "Simulazione interna", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 13, openPnl: 0, monthly: 137.87, annual: 486.32 },
  { key: "berto-3-demo", name: "BERTO 3", symbol: "DAX", platform: "MetaTrader 5", channel: "Axi DEMO", state: "Attivo", connection: "Connesso", positions: 0, closed: 2, openPnl: null, monthly: 24.20, annual: 24.20 },
  { key: "berto-4-paper", name: "BERTO 4", symbol: "US500", platform: "Simulazione interna", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 6, openPnl: 0, monthly: 54.38, annual: 208.91 },
  { key: "berto-5-paper", name: "BERTO 5", symbol: "GBPUSD", platform: "Simulazione interna", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 1, closed: 5, openPnl: -8.26, monthly: -25.32, annual: 96.47 },
  { key: "berto-6-paper", name: "BERTO 6", symbol: "NASDAQ", platform: "Simulazione interna · fonte MT5", channel: "PAPER", state: "In attesa", connection: "In attesa", positions: 0, closed: 0, openPnl: 0, monthly: 0, annual: null },
  { key: "berto-7-paper", name: "BERTO 7", symbol: "US100", platform: "Simulazione interna", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 10, openPnl: 0, monthly: 46.16, annual: 274.63 },
  { key: "berto-8-paper", name: "BERTO 8", symbol: "US500", platform: "Simulazione interna", channel: "PAPER", state: "In attesa", connection: "In attesa", positions: 0, closed: 0, openPnl: 0, monthly: null, annual: null },
  { key: "berto-9-paper", name: "BERTO 9", symbol: "US500", platform: "Simulazione interna", channel: "PAPER", state: "In attesa", connection: "In attesa", positions: 0, closed: 0, openPnl: 0, monthly: null, annual: null },
  { key: "berto-10-paper", name: "BERTO 10", symbol: "US500", platform: "Simulazione interna", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 10, openPnl: 0, monthly: 46.16, annual: 274.63 },
  { key: "berto-10-demo", name: "BERTO 10", symbol: "US500", platform: "MetaTrader 4", channel: "Axi DEMO", state: "Non verificabile", connection: "Connesso", positions: 3, closed: 100, openPnl: null, monthly: null, annual: null },
  { key: "andrea-9-paper", name: "ANDREA9", symbol: "US500", platform: "Simulazione interna · fonte MT5", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 8, openPnl: 0, monthly: 41.20, annual: 162.60 },
  { key: "andrea-10-paper", name: "ANDREA10", symbol: "US500 / USTECH", platform: "Simulazione interna · fonte MT5", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 6, openPnl: 0, monthly: 19.40, annual: 81.20 },
  { key: "andrea-10-demo", name: "ANDREA10", symbol: "US500 / USTECH", platform: "MetaTrader 5", channel: "Axi DEMO", state: "In attesa", connection: "Connesso", positions: 0, closed: 0, openPnl: null, monthly: null, annual: null },
  { key: "five-brains-paper", name: "FIVE BRAINS", symbol: "US500 / USTECH", platform: "Simulazione interna · fonte MT5", channel: "PAPER", state: "Attivo", connection: "Feed attivo", positions: 0, closed: 24, openPnl: 0, monthly: 92.10, annual: 233.40 },
];

const money = (value: number | null) => value === null
  ? "Non disponibile"
  : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;

function Connection({ state }: { state: Bot["connection"] }) {
  const kind = state === "Connesso" || state === "Feed attivo" ? "online"
    : state === "In attesa" ? "waiting" : "unknown";
  return <span className={`berto-connection ${kind}`}><i />{state}</span>;
}

function Trend({ value }: { value: number | null }) {
  if (value === null) return <span className="berto-unavailable">Non disponibile</span>;
  return <span className={`berto-value ${value > 0 ? "positive" : value < 0 ? "negative" : ""}`}>{money(value)}</span>;
}

export function Redesign() {
  const [channel, setChannel] = useState<"Tutti" | Channel>("Tutti");
  const [selected, setSelected] = useState<Bot | null>(null);
  const displayed = useMemo(() => channel === "Tutti" ? bots : bots.filter(bot => bot.channel === channel), [channel]);
  const demos = bots.filter(bot => bot.channel === "Axi DEMO").length;
  const paper = bots.filter(bot => bot.channel === "PAPER").length;

  return <main className="berto-redesign dark">
    <style>{`
      .berto-redesign{min-height:100dvh;background:#10151c;color:#dce3eb;padding:30px clamp(16px,3vw,44px) 48px;font-family:var(--app-font-sans),sans-serif;position:relative;isolation:isolate}
      .berto-redesign:before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;opacity:.18;background-image:radial-gradient(#9aacbf 0.45px,transparent .45px);background-size:7px 7px}
      .berto-wrap{max-width:1480px;margin:0 auto}
      .berto-topline{display:flex;justify-content:space-between;align-items:center;gap:16px;border-bottom:1px solid #27313b;padding-bottom:15px}
      .berto-brand{display:flex;align-items:center;gap:11px}
      .berto-mark{width:31px;height:31px;border:1px solid #3d505b;display:grid;place-items:center;color:#54c6ad;font:700 12px var(--app-font-mono),monospace;transform:rotate(45deg)}
      .berto-mark span{transform:rotate(-45deg)}
      .berto-wordmark{font:700 12px var(--app-font-mono),monospace;letter-spacing:.12em;color:#edf2f6}
      .berto-wordmark small{display:block;margin-top:4px;color:#798694;font:9px var(--app-font-mono),monospace;letter-spacing:.08em}
      .berto-live-note{font:10px var(--app-font-mono),monospace;color:#8795a2;letter-spacing:.04em}
      .berto-heading{display:flex;justify-content:space-between;align-items:flex-end;gap:22px;padding:31px 0 22px}
      .berto-kicker{color:#55c3aa;font:10px var(--app-font-mono),monospace;letter-spacing:.16em;text-transform:uppercase}
      .berto-heading h1{font:600 clamp(26px,3vw,39px) var(--app-font-serif),sans-serif;letter-spacing:-.045em;margin:8px 0 7px;color:#f0f2f3}
      .berto-heading p{max-width:650px;margin:0;color:#94a0ab;font-size:12px;line-height:1.65}
      .berto-preview{white-space:nowrap;color:#e6b96b;border:1px solid #665438;background:#29241b;padding:8px 10px;font:10px var(--app-font-mono),monospace;letter-spacing:.08em;text-transform:uppercase}
      .berto-overview{display:grid;grid-template-columns:minmax(220px,1.35fr) 1fr 1fr;gap:1px;background:#29323b;border:1px solid #29323b;margin-bottom:22px}
      .berto-overview-cell{background:#161d25;padding:13px 16px;display:flex;justify-content:space-between;align-items:center;min-height:61px}
      .berto-overview-cell span{font-size:10px;color:#93a0ab}
      .berto-overview-cell strong{font:500 13px var(--app-font-mono),monospace;color:#dbe2e9}
      .berto-overview-cell .demo-count{color:#e6b96b}.berto-overview-cell .paper-count{color:#5fc4af}
      .berto-toolbar{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:10px}
      .berto-toolbar-title{font:11px var(--app-font-mono),monospace;color:#aeb8c1;letter-spacing:.08em;text-transform:uppercase}
      .berto-filter{display:flex;border:1px solid #303b46;background:#141a21;padding:3px;gap:3px}
      .berto-filter button{border:0;background:transparent;color:#8995a0;font:10px var(--app-font-mono),monospace;padding:7px 11px;cursor:pointer}
      .berto-filter button[aria-pressed="true"]{background:#29343c;color:#e4ecee}
      .berto-table-shell{border:1px solid #29333d;background:#151b22;overflow:hidden}
      .berto-table-head,.berto-row{display:grid;grid-template-columns:1.05fr 1.08fr .78fr .88fr .57fr .57fr .8fr .88fr 82px;align-items:center;column-gap:10px}
      .berto-table-head{min-height:36px;padding:0 17px;background:#1b232c;border-bottom:1px solid #303944;color:#788691;font:9px var(--app-font-mono),monospace;letter-spacing:.1em;text-transform:uppercase}
      .berto-row{padding:12px 17px;min-height:67px;border-bottom:1px solid #252e37;transition:background .18s ease}
      .berto-row:last-child{border-bottom:0}.berto-row:hover{background:#19232b}
      .berto-bot{display:flex;align-items:center;gap:10px;min-width:0}
      .berto-id{width:34px;height:34px;flex:0 0 auto;display:grid;place-items:center;border:1px solid #34414b;color:#d5dee4;font:10px var(--app-font-mono),monospace}
      .berto-id.axi{border-color:#655438;color:#e7bd73}.berto-id.paper{border-color:#335d57;color:#6dc5b2}
      .berto-bot-name{font:600 11px var(--app-font-mono),monospace;color:#e6ebef}
      .berto-symbol{display:block;margin-top:4px;font:9px var(--app-font-mono),monospace;color:#84919d}
      .berto-channel{display:flex;flex-direction:column;gap:4px;min-width:0}
      .berto-channel strong{font:500 10px var(--app-font-mono),monospace;color:#d6dfe4}
      .berto-channel small{font:9px var(--app-font-mono),monospace;color:#84919d}
      .berto-connection{display:inline-flex;align-items:center;gap:7px;font:10px var(--app-font-mono),monospace;white-space:nowrap}
      .berto-connection i{width:6px;height:6px;flex:0 0 auto;border-radius:50%;background:#5ec4a8}
      .berto-connection.online{color:#7bcbb7}.berto-connection.waiting{color:#dfb768}.berto-connection.waiting i{background:#d6aa58}
      .berto-connection.unknown{color:#97a1aa}.berto-connection.unknown i{background:#7b8790}
      .berto-value{font:10px var(--app-font-mono),monospace;white-space:nowrap;color:#d9e0e4}
      .berto-value.positive{color:#64c7ad}.berto-value.negative{color:#df8279}
      .berto-submetric{font:9px var(--app-font-mono),monospace;color:#8c98a2}
      .berto-unavailable{font:9px var(--app-font-mono),monospace;color:#89939d}
      .berto-state{font:9px var(--app-font-mono),monospace;color:#c6d0d7}
      .berto-state.active{color:#69c8ae}.berto-state.waiting{color:#dfb768}.berto-state.unknown{color:#9aa4ac}
      .berto-cell-label{display:none}
      .berto-period-row{display:grid;grid-template-columns:28px minmax(0,1fr);gap:4px;align-items:center}
      .berto-period-row>small{font:8px var(--app-font-mono),monospace;color:#75838d;text-transform:uppercase}
      .berto-chart-button{height:29px;border:1px solid #43535e;background:transparent;color:#d6e1e5;cursor:pointer;font:10px var(--app-font-mono),monospace;transition:background .18s,color .18s}
      .berto-chart-button:hover{background:#26343a;color:#72d0b8}
      .berto-footnote{display:flex;justify-content:space-between;gap:16px;margin-top:12px;color:#75828e;font-size:10px;line-height:1.6}
      .berto-footnote b{color:#b6c0c7;font-weight:500}
      .berto-key{display:flex;gap:14px;flex-wrap:wrap}
      .berto-key span{display:inline-flex;align-items:center;gap:6px}
      .berto-key i{width:6px;height:6px;border-radius:50%;background:#e6b96b}.berto-key .key-paper{background:#5fc4af}
      .berto-modal-backdrop{position:fixed;inset:0;z-index:10;background:rgba(5,9,13,.72);display:grid;place-items:center;padding:16px}
      .berto-modal{width:min(540px,100%);border:1px solid #394651;background:#171f27;box-shadow:0 24px 80px #0008;padding:22px}
      .berto-modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:15px;border-bottom:1px solid #303b45;padding-bottom:14px}
      .berto-modal-head h2{margin:0;font:600 18px var(--app-font-serif),sans-serif;color:#ecf0f1}
      .berto-modal-head p{margin:5px 0 0;color:#91a0aa;font:10px var(--app-font-mono),monospace}
      .berto-close{border:1px solid #3b4650;background:transparent;color:#aeb9c1;width:30px;height:30px;font-size:17px;cursor:pointer}
      .berto-chart-area{height:170px;margin:18px 0 14px;border:1px solid #2b3941;background:linear-gradient(180deg,#18272a 0%,#172027 100%);position:relative;overflow:hidden}
      .berto-chart-area:before{content:"";position:absolute;inset:0;background:linear-gradient(to bottom,transparent 32%,#35444a 33%,transparent 33.5%,transparent 66%,#35444a 67%,transparent 67.5%),linear-gradient(to right,transparent 24%,#35444a 24.5%,transparent 25%,transparent 49%,#35444a 49.5%,transparent 50%,transparent 74%,#35444a 74.5%,transparent 75%);opacity:.5}
      .berto-chart-line{position:absolute;inset:26px 15px 30px;width:calc(100% - 30px);height:calc(100% - 56px)}
      .berto-chart-note{display:flex;justify-content:space-between;color:#85939c;font:9px var(--app-font-mono),monospace}
      .berto-modal-copy{margin:13px 0 0;color:#a5b0b8;font-size:11px;line-height:1.6}
      @media(max-width:900px){.berto-table-shell{overflow-x:auto}.berto-table-head,.berto-row{min-width:1060px}}
      @media(max-width:650px){.berto-redesign{padding:18px 12px 32px}.berto-live-note{display:none}.berto-heading{align-items:flex-start;flex-direction:column;padding:25px 0 18px}.berto-preview{align-self:flex-start}.berto-overview{grid-template-columns:1fr}.berto-overview-cell{min-height:48px}.berto-toolbar{align-items:flex-start;flex-direction:column}.berto-table-shell{border:0;background:transparent;overflow:visible}.berto-table-head{display:none;min-width:0}.berto-row{min-width:0;position:relative;grid-template-columns:1fr 1fr;gap:11px 10px;padding:14px;margin-bottom:9px;border:1px solid #2b353f;background:#151c23}.berto-bot{grid-column:1 / -1;padding-bottom:9px;border-bottom:1px solid #2b343d}.berto-channel{grid-column:1 / 2}.berto-state{grid-column:2 / 3;justify-self:end;align-self:center;text-align:right}.berto-row>div:nth-child(4){grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between;gap:8px}.berto-cell-label{display:block;margin-bottom:4px;color:#768590;font:8px var(--app-font-mono),monospace;letter-spacing:.1em;text-transform:uppercase}.berto-row>div:nth-child(5),.berto-row>div:nth-child(6),.berto-row>div:nth-child(7){display:flex;flex-direction:column;align-items:flex-start}.berto-row>div:nth-child(8){grid-column:1;display:flex;flex-direction:column;align-items:flex-start}.berto-period-row{grid-template-columns:28px minmax(0,1fr)}.berto-period-row>small{display:none}.berto-row .berto-chart-button{grid-column:2;justify-self:end;align-self:end;width:90px}.berto-footnote{flex-direction:column}.berto-symbol{font-size:10px}}
    `}</style>
    <div className="berto-wrap">
      <header className="berto-topline">
        <div className="berto-brand">
          <div className="berto-mark"><span>V</span></div>
          <div className="berto-wordmark">VECTOR AI<small>TRADING PLATFORM / BOT</small></div>
        </div>
        <div className="berto-live-note">RIEPILOGO OPERATIVO&nbsp; / &nbsp;DATI DIMOSTRATIVI</div>
      </header>

      <section className="berto-heading">
        <div>
          <div className="berto-kicker">Bot · performance</div>
          <h1>Riepilogo bot</h1>
          <p>Una vista per confrontare simulazioni interne e bot Axi DEMO, mantenendo separati canali, P/L aperto e risultati realizzati per periodo.</p>
        </div>
        <div className="berto-preview">Anteprima · valori illustrativi</div>
      </section>

        <section className="berto-overview" aria-label="Composizione dei canali">
        <div className="berto-overview-cell"><span>Contesti in vista</span><strong>{bots.length} bot / canali</strong></div>
        <div className="berto-overview-cell"><span>Axi DEMO · MT4 / MT5</span><strong className="demo-count">{demos} bot</strong></div>
        <div className="berto-overview-cell"><span>Simulazioni interne</span><strong className="paper-count">{paper} bot PAPER</strong></div>
      </section>

      <div className="berto-toolbar">
        <div className="berto-toolbar-title">Stato e risultati per bot</div>
        <div className="berto-filter" role="group" aria-label="Filtra canale">
          {(["Tutti", "Axi DEMO", "PAPER"] as const).map(option =>
            <button key={option} type="button" aria-pressed={channel === option} onClick={() => setChannel(option)}>{option}</button>
          )}
        </div>
      </div>

      <section className="berto-table-shell" aria-label="Riepilogo delle strategie BERTO">
        <div className="berto-table-head" aria-hidden="true">
          <span>Bot</span><span>Canale / piattaforma</span><span>Stato bot</span><span>Connessione / fonte</span><span>Posizioni</span><span>Chiusi</span><span>P/L aperto</span><span>Mese / anno</span><span>Grafico</span>
        </div>
        {displayed.map(bot => <article className="berto-row" key={bot.key}>
          <div className="berto-bot">
          <div className={`berto-id ${bot.channel === "PAPER" ? "paper" : "axi"}`}>{bot.name === "FIVE BRAINS" ? "FB" : bot.name.startsWith("BERTO ") ? bot.name.slice(6) : bot.name.replace("ANDREA", "A")}</div>
          <div><div className="berto-bot-name">{bot.name}</div><span className="berto-symbol">{bot.symbol}</span></div>
          </div>
          <div className="berto-channel">
            <strong>{bot.channel}</strong>
            <small>{bot.platform}</small>
          </div>
          <div className={`berto-state ${bot.state === "Attivo" ? "active" : bot.state === "In attesa" ? "waiting" : "unknown"}`}><span className="berto-cell-label">Stato bot</span>{bot.state}</div>
          <div><span className="berto-cell-label">{bot.channel === "PAPER" ? "Fonte dati" : "Terminale"}</span><Connection state={bot.connection} /></div>
          <div className="berto-metric-cell"><span className="berto-cell-label">Posizioni aperte</span><span className={bot.positions === null ? "berto-unavailable" : "berto-submetric"}>{bot.positions === null ? "Non disponibile" : bot.positions}</span></div>
          <div className="berto-metric-cell"><span className="berto-cell-label">Trade chiusi</span><span className={bot.closed === null ? "berto-unavailable" : "berto-submetric"}>{bot.closed === null ? "Non disponibile" : bot.closed}</span></div>
          <div className="berto-metric-cell"><span className="berto-cell-label">P/L aperto</span><Trend value={bot.openPnl} /></div>
          <div className="berto-metric-cell"><span className="berto-cell-label">Mese / anno</span><div className="berto-period-row"><small>Mese</small><Trend value={bot.monthly} /></div><div className="berto-period-row"><small>Anno</small><Trend value={bot.annual} /></div></div>
          <button className="berto-chart-button" type="button" onClick={() => setSelected(bot)}>Grafico</button>
        </article>)}
      </section>

      <footer className="berto-footnote">
        <div><b>Anteprima:</b> tutti gli importi e i conteggi sono illustrativi. “Non disponibile” non significa zero. Il report MT4 corrente restituisce solo gli ultimi 100 eseguiti: finché non è verificata la copertura del periodo, il rendimento mensile e annuale resta indisponibile.</div>
        <div className="berto-key"><span><i />Axi DEMO</span><span><i className="key-paper" />PAPER interno</span></div>
      </footer>
    </div>

    {selected && <div className="berto-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setSelected(null); }}>
      <section className="berto-modal" role="dialog" aria-modal="true" aria-labelledby="berto-chart-title">
        <div className="berto-modal-head">
          <div><h2 id="berto-chart-title">{selected.name} · Grafico</h2><p>{selected.channel} / {selected.platform} · {selected.symbol}</p></div>
          <button className="berto-close" type="button" aria-label="Chiudi grafico" onClick={() => setSelected(null)}>×</button>
        </div>
        <div className="berto-chart-area">
          {selected.monthly === null ? <div className="berto-modal-copy" style={{ padding: 18 }}>Serie non disponibile in questa anteprima.</div> : <svg className="berto-chart-line" viewBox="0 0 500 120" preserveAspectRatio="none" aria-label="Andamento illustrativo">
            <polyline points="0,94 38,88 72,99 108,72 149,79 184,62 220,68 260,45 300,54 338,31 375,43 418,19 458,29 500,8" fill="none" stroke="#65c7ad" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            <polyline points="0,94 38,88 72,99 108,72 149,79 184,62 220,68 260,45 300,54 338,31 375,43 418,19 458,29 500,8 500,120 0,120" fill="rgba(101,199,173,.07)" stroke="none" />
          </svg>}
        </div>
        <div className="berto-chart-note"><span>PERIODO ILLUSTRATIVO · 12 MESI</span><span>P/L aperto: {money(selected.openPnl)}</span></div>
        <p className="berto-modal-copy">Grafico dimostrativo: non collegato a un feed né a dati storici verificati. I risultati mensili e annuali restano separati per canale.</p>
      </section>
    </div>}
  </main>;
}

export default Redesign;
