import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { axiServerTimestampToUtc } from "../../artifacts/api-server/src/lib/broker/axi-time";
import type { Bar } from "../../artifacts/api-server/src/lib/andrea9-engine";
import { methods, simulate, statistics, type Method, type Trade } from "./engine";

async function main() {
const output = pathToFileURL(resolve(dirname(process.argv[1]), "../../generated-artifacts/strategy-study") + "/");
const csv = await readFile(new URL("source.csv", output), "utf8");
// Single JSON column from executeSql; JSON strings cannot contain literal line breaks.
const raw = csv.trim().split(/\r?\n/).slice(1).map(line =>
  JSON.parse(line.startsWith('"') ? line.slice(1, -1).replace(/""/g, '"') : line));
const names: Record<Method, string> = { TREND: "Tendenza EMA20/50", BREAKOUT: "Rottura canale H1 a 20 barre", REENTRY: "Rientro Andrea9 H1/H4" };
const escape = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (n: number | null) => n === null ? "—" : n.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const samples = raw.map(s => {
  if (s.source !== "MT5_NATIVE_STATISTICAL_V1" || s.environment !== "DEMO" || s.readOnly !== true ||
    s.fallback || !["US500", "USTECH"].includes(s.symbol)) throw Error("Unverified or wrong native source");
  const quote = Date.parse(axiServerTimestampToUtc(new Date(s.quoteTime * 1000).toISOString()));
  const frames = Object.fromEntries(Object.entries(s.bars).map(([frame, values]) => [frame,
    (values as { time: number; open: number; high: number; low: number; close: number }[]).map(({ time, ...bar }) => ({
      ...bar, timestamp: axiServerTimestampToUtc(new Date(time * 1000).toISOString()),
    }))])) as Record<"h1" | "h4" | "m1", Bar[]>;
  for (const [frame, duration] of [["h1", 3600000], ["h4", 14400000], ["m1", 60000]] as const) {
    if (frames[frame].some((b, i, a) => !Number.isFinite(Date.parse(b.timestamp)) ||
      Date.parse(b.timestamp) + duration > quote ||
      [b.open, b.high, b.low, b.close].some(v => !Number.isFinite(v) || v <= 0) ||
      b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close) ||
      i > 0 && Date.parse(b.timestamp) <= Date.parse(a[i - 1].timestamp))) throw Error(`Invalid ${s.symbol} ${frame} native bars`);
  }
  if (Math.abs(Date.parse(s.observedAt) - quote) > 15000) throw Error("Snapshot clock inconsistency");
  if (!(s.ask >= s.bid && s.pointValue > 0)) throw Error("Unknown cost conversion");
  return { ...s, frames };
});
if (new Set(samples.map(s => s.symbol)).size !== 2) throw Error("Two distinct native contracts required");
const rows = samples.flatMap(s => methods.map(method => {
  const costs = { spread: s.ask - s.bid, pointValue: s.pointValue, commission: 1, slippageAtr: .02 };
  const boundary = s.frames.h1[Math.floor(s.frames.h1.length * .7)].timestamp;
  const base = simulate(method, s.frames.h1, s.frames.h4, costs);
  const train = base.trades.filter(t => t.closedAt < boundary);
  const test = base.trades.filter(t => t.openedAt >= boundary);
  const purged = base.trades.length - train.length - test.length;
  const stress = [2, 3].map(factor => statistics(simulate(method, s.frames.h1, s.frames.h4, costs, factor)
    .trades.filter(t => t.openedAt >= boundary)).netR);
  return { symbol: s.symbol, method, boundary, train: statistics(train), test: statistics(test),
    stress2R: stress[0], stress3R: stress[1], excluded: base.excludedPaths, purged, trades: base.trades,
    currentSizingReady: s.riskChecks.buy.ready && s.riskChecks.sell.ready };
}));
const metadata = samples.map(s => ({
  symbol: s.symbol, receivedAt: s.receivedAt, observedAt: s.observedAt,
  h1: s.frames.h1.length, h1Start: s.frames.h1[0].timestamp, h1End: s.frames.h1.at(-1)!.timestamp,
  h4: s.frames.h4.length, m1: s.frames.m1.length, spread: s.ask - s.bid, pointValue: s.pointValue,
  currentBuy: s.riskChecks.buy.ready ? "VERIFICATO SOLO AL CAMPIONE ATTUALE" : s.riskChecks.buy.reason,
  currentSell: s.riskChecks.sell.ready ? "VERIFICATO SOLO AL CAMPIONE ATTUALE" : s.riskChecks.sell.reason,
}));
const result = { generatedAt: new Date().toISOString(), status: "EXPLORATORY_NOT_VALIDATED",
  sourceSha256: createHash("sha256").update(csv).digest("hex"), source: "PRODUCTION_READ_ONLY_NATIVE_SNAPSHOT",
  metadata, rows, pairs: { status: "NOT_SIMULATED",
    reason: "Nessuna verifica della stabilità della relazione né del dimensionamento simultaneo delle due gambe; US100 non supera il controllo lotto/rischio attuale." } };
await writeFile(new URL("results.json", output), JSON.stringify(result, null, 2));

const tableRows = rows.map(r => `<tr><th>${escape(r.symbol)}<br><span>${escape(names[r.method])}</span></th>
  <td>${r.train.count}</td><td>${fmt(r.train.netR)}</td><td>${r.test.count} (${r.test.long} L / ${r.test.short} S)</td>
  <td>${fmt(r.test.netR)}</td><td>${fmt(r.test.meanR)}</td><td>${fmt(r.test.drawdownR)}</td>
  <td>${r.test.count ? fmt(r.test.wins / r.test.count * 100) + "%" : "—"}</td>
  <td>${fmt(r.stress2R)}</td><td>${fmt(r.stress3R)}</td></tr>`).join("");
const traded = rows.filter(r => r.test.count > 0);
const best = [...traded].sort((a, b) => b.test.netR - a.test.netR)[0];
const headline = best ? `Nel segmento successivo, il risultato più alto del modello è ${escape(names[best.method])} su ${escape(best.symbol)}: ${fmt(best.test.netR)} R su ${best.test.count} operazioni ipotetiche.`
  : "Nessun metodo ha generato operazioni valutabili nel segmento successivo.";
const detail = rows.map(r => `<details><summary>${escape(r.symbol)} · ${escape(names[r.method])}: registro delle ${r.trades.length} simulazioni</summary>
  <p>Esclusioni percorso: ${r.excluded}; operazioni a cavallo della separazione temporale escluse dal confronto: ${r.purged}. Orari UTC; l’ora di chiusura intrabar è approssimata alla fine della H1.</p>
  <table><thead><tr><th>Apertura UTC</th><th>Chiusura UTC</th><th>Lato</th><th>R lordo del percorso</th><th>R netto stimato</th><th>Uscita</th></tr></thead><tbody>
  ${r.trades.map(t => `<tr><td>${escape(t.openedAt)}</td><td>${escape(t.closedAt)}</td><td>${t.side === "buy" ? "Long" : "Short"}</td><td>${fmt(t.grossR)}</td><td>${fmt(t.netR)}</td><td>${escape(t.exit)}</td></tr>`).join("")}</tbody></table></details>`).join("");
const html = `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Andrea9 · Studio esplorativo long/short</title><style>
:root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#f5f6f8;color:#192635;font:16px/1.55 system-ui,sans-serif}
main{max-width:1200px;margin:auto;padding:36px 22px 70px}h1{font-size:clamp(28px,4vw,44px);line-height:1.15;margin:12px 0 22px}h2{margin-top:36px}
p,li{max-width:88ch}a{color:#145879}.eyebrow{font-weight:700;text-transform:uppercase;letter-spacing:.12em;font-size:12px}.notice{border-left:5px solid #ba7100;background:#fff4db;padding:18px 22px}
table{border-collapse:collapse;width:100%;font-size:13px;background:white}th,td{padding:11px;text-align:right;border-bottom:1px solid #dce0e5;vertical-align:top}th:first-child,td:first-child{text-align:left}th{font-weight:650}th span{font-weight:400}.scroll{overflow-x:auto}
details{margin:12px 0;padding:14px;background:white;border:1px solid #dce0e5;overflow-x:auto}summary{cursor:pointer;font-weight:650}small,.muted{color:#53616f}code{overflow-wrap:anywhere;font-size:12px}@media print{body{background:white}main{padding:0}.scroll{overflow:visible}table{font-size:10px}}
</style><main><div class="eyebrow">B&Z · Andrea9 · Solo studio e simulazione</div>
<h1>Confronto esplorativo di strategie long e short</h1>
<div class="notice"><strong>Nessuna strategia è validata per l’operatività da questo studio.</strong>
<p>${headline} È una classifica descrittiva di questo piccolo campione, non la selezione di un vincitore da attivare. Nessun ordine DEMO o LIVE è stato inviato e nessun bot è stato modificato.</p></div>
<h2>Quali dati sono davvero disponibili</h2>
<p>Campioni nativi Axi DEMO già presenti nel database pubblicato, letti senza modificarlo. Nessuna nuova richiesta al bridge. Lo storico H1 contiene 500 barre per strumento; non è uno studio pluriennale. I prezzi osservati sono separati dalle ipotesi di esecuzione e costo.</p>
<div class="scroll"><table><thead><tr><th>Contratto</th><th>Prima H1 UTC</th><th>Ultima H1 UTC</th><th>H1 / H4 / M1</th><th>Spread campione</th><th>EUR / punto / lotto</th></tr></thead><tbody>
${metadata.map(m => `<tr><th>${escape(m.symbol)}</th><td>${escape(m.h1Start)}</td><td>${escape(m.h1End)}</td><td>${m.h1} / ${m.h4} / ${m.m1}</td><td>${fmt(m.spread)}</td><td>${fmt(m.pointValue)}</td></tr>`).join("")}</tbody></table></div>
<p class="muted">Snapshot ricevuti: ${metadata.map(m => `${escape(m.symbol)} ${escape(m.receivedAt)}`).join(" · ")}. Gli snapshot sono storici rispetto alla lettura del report: non sono quotazioni utilizzabili ora.</p>
<h2>Risultati ipotetici, dopo costi stimati</h2>
<p><strong>R</strong> indica il risultato diviso per la distanza iniziale dello stop, pari a 1,5 ATR14. Non sono euro di guadagno né rendimenti di un conto reale. Nessun interesse composto, reintegro del capitale o somma ai risultati dei bot. Il drawdown mostrato riguarda soltanto la successione di operazioni chiuse, non tutta l’escursione intrabar.</p>
<div class="scroll"><table><thead><tr><th>Metodo / strumento</th><th>Trade iniziali</th><th>R iniziali</th><th>Trade successivi</th><th>R successivi</th><th>R medio</th><th>DD chiusure R</th><th>Vincenti</th><th>R con spread ×2</th><th>R con spread ×3</th></tr></thead><tbody>${tableRows}</tbody></table></div>
<p>Confine temporale: ${rows.map(r => `${r.symbol} ${r.boundary}`).filter((s, i, a) => a.indexOf(s) === i).map(escape).join(" · ")}. Primo 70% delle barre: segmento iniziale; ultimo 30%: segmento successivo. Nessun parametro è stato scelto usando il segmento successivo, e nessuna ottimizzazione è stata eseguita. Il segmento successivo è una verifica esplorativa, non una certificazione fuori campione.</p>
<h2>Regole fissate prima della simulazione</h2><ul>
<li><strong>Tendenza:</strong> EMA20 sopra EMA50 e EMA50 crescente rispetto a tre H1 prima → long; condizioni inverse → short. Obiettivo 3 ATR, stop 1,5 ATR.</li>
<li><strong>Rottura:</strong> chiusura H1 oltre il massimo o minimo delle 20 H1 precedenti, esclusa la candela del segnale. Ingresso nella direzione della rottura; obiettivo 3 ATR, stop 1,5 ATR.</li>
<li><strong>Rientro:</strong> valutatore Andrea9 già esistente, con parametri di base Z=2, EMA50, ATR14 e contesto H4 disponibile alla decisione. Obiettivo EMA50, stop 1,5 ATR; rapporto rendimento/rischio netto stimato minimo 1,2 prima di entrare. Le uscite intraday di questo confronto differiscono dal mantenimento fino a 48 H1 dell’Andrea9 operativo: non è il suo rendimento operativo.</li>
<li><strong>Per tutti:</strong> riscaldamento iniziale di 100 H1; solo segnali di candele chiuse; ingresso all’apertura H1 successiva; una posizione per metodo e strumento. Sessione di ricerca 10:00–17:00 UTC, chiusura entro le 17:00 UTC: scelta di studio, non orario ottimizzato né modifica delle regole BERTO.</li>
<li>Se stop e obiettivo sono toccati nella stessa H1, viene applicato lo stop. Gap avversi sullo stop eseguiti all’apertura peggiore; nessun miglioramento favorevole sul target. Una posizione con percorso H1 mancante è esclusa e conteggiata, mai trasformata in un guadagno o in un risultato zero.</li></ul>
<h2>Costi e limiti che impediscono di chiamarli profitti verificati</h2><ul>
<li>Spread del solo snapshot attuale applicato al passato; scenari ×2 e ×3. Non è disponibile la serie storica degli spread: questi scenari non ne ricostruiscono i valori reali.</li>
<li>Slippage ipotizzato pari a 0,02 ATR per lato; commissione ipotizzata di 1 EUR per lotto per lato, coerente con la configurazione attuale ma non certificata come costo storico effettivo. Conversione punti/EUR del campione, non conversioni storiche.</li>
<li>Nessuna posizione pianificata overnight. Non si stima il rendimento di strategie mantenute durante il rollover. Nessuna verifica storica di margini, lotti minimi e preflight a ogni ingresso.</li>
<li>USTECH/US100 al campione attuale: ${escape(metadata.find(m => m.symbol === "USTECH")?.currentBuy)}. Le sue simulazioni normalizzate non dimostrano che il budget attuale possa eseguirle. Anche il controllo US500 attuale non prova la fattibilità di ogni ingresso storico.</li>
<li>Solo OHLC H1, non tick o un percorso M1 completo dell’intero periodo. Le pause fra candele non provano la continuità del feed. Le esclusioni possono introdurre distorsioni; numeri piccoli non permettono stime affidabili della perdita futura.</li>
<li>Le tre famiglie e due strumenti sono sei confronti, non prove indipendenti. Selezionare il risultato migliore dopo averli osservati introduce selezione: servono nuove osservazioni mai usate prima di adottarlo.</li></ul>
<h2>Rapporto US500–US100: perché non attribuisco un guadagno</h2>
<p><strong>Non simulato economicamente.</strong> ${escape(result.pairs.reason)} La correlazione non basta a dimostrare una relazione stabile. Mancano una verifica separata della relazione, costi simultanei delle due gambe e prove di eseguibilità. Non è una strategia senza rischio e non aggira il limite del lotto minimo.</p>
<h2>Cosa significa per Andrea9</h2>
<p>Questo confronto non autorizza l’attivazione del metodo con il risultato più alto. Il passo utile è raccogliere nuovo storico con costi verificabili e mettere alla prova ipotesi già fissate, includendo perdite e periodi sfavorevoli. Una combinazione di strategie deve essere verificata come combinazione: sommare i vincitori di oggi non dimostra che riduca le perdite domani.</p>
<h2>Registri riproducibili</h2>${detail}
<h2>Fonti e riproducibilità</h2><p>Dati: snapshot MT5 nativi del progetto; produzione interrogata in sola lettura. Script locale: <code>tools/strategy-study/run.ts</code> e <code>engine.ts</code>. Impronta SHA-256 del campione sanitizzato: <code>${result.sourceSha256}</code>. Report generato: ${escape(result.generatedAt)}.</p>
<p>Riferimenti concettuali, non prove di rendimento su Axi: <a href="https://www.aqr.com/-/media/AQR/Documents/Insights/Journal-Article/AQR-JPM-Fall-2017.pdf">AQR, trend following (2017)</a>;
<a href="https://www.cmegroup.com/content/dam/cmegroup/education/files/jpm-momentum-strategies-2015-04-15-1681565.pdf">J.P. Morgan / CME, momentum e rischi (2015)</a>;
<a href="https://www.nber.org/system/files/working_papers/w7032/w7032.pdf">NBER, pairs trading (1999)</a>.</p>
</main></html>`;
if (Buffer.byteLength(html) > 5242880) throw Error("Report exceeds 5 MiB");
await writeFile(new URL("confronto-paper.html", output), html);
console.log(JSON.stringify({ metadata, comparison: rows.map(({ trades, ...row }) => row), reportBytes: Buffer.byteLength(html) }, null, 2));
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
