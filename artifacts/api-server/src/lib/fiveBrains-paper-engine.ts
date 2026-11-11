import { createHash } from "node:crypto";
import type { BertoSimulationTrade } from "@workspace/api-zod";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";
import { fiveBrainsMarket } from "./fiveBrains-markets";

export const FIVE_BRAINS_PAPER_ID = "FIVE_BRAINS_PAPER";
export const FIVE_BRAINS_INITIAL_CAPITAL_EUR = 5000;
export const FIVE_BRAINS_RISK_PERCENT = 2;
export const FIVE_BRAINS_ATR_PERIOD = 14;

export type FiveBrainsPaperBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

export type FiveBrainsPaperPosition = {
  id: string;
  symbol?: string;
  side: "buy" | "sell";
  entry: number;
  stop: number;
  volume: number;
  pointValuePerLot: number;
  riskAmount: number;
  openedAt: string;
  lastProcessedM1: number;
  pnlHistory: { at: string; netProfit: number }[];
  entryNewsPolicy?: "PAPER_SINGLE_SOURCE" | "PAPER_LATEST_AVAILABLE";
  entryNewsPublishedAt?: string;
  entryWithoutNews?: boolean;
  learningProfile?: "baseline" | "responsive" | "selective" | "strict";
};

export type FiveBrainsPaperBook = {
  cash: number;
  equity: number;
  peakEquity: number;
  maxDrawdownPct: number;
  closedTrades: number;
  wins: number;
  grossProfit: number;
  grossLoss: number;
  position: FiveBrainsPaperPosition | null;
  lastCycleAt: string | null;
  manualCloseRequestedAt?: string;
};

export type FiveBrainsPaperMarket = {
  symbol?: string;
  observedAt: string;
  quoteAt: string;
  bid: number;
  ask: number;
  pointValuePerLot: number;
  minimumLot: number;
  maximumLot: number;
  lotStep: number;
  m1: FiveBrainsPaperBar[];
  m5: FiveBrainsPaperBar[];
};

export type FiveBrainsPaperSignal = {
  ready: boolean;
  symbol?: string;
  refreshPending?: boolean;
  newsPolicy?: "PAPER_SINGLE_SOURCE" | "PAPER_LATEST_AVAILABLE";
  newsPublishedAt?: string;
  newsPending?: boolean;
  decision?: "BUY" | "SELL" | "WAIT" | "NO_TRADE";
  hardVeto?: boolean;
  sizeMultiplier?: number;
  learningProfile?: FiveBrainsPaperPosition["learningProfile"];
};

export function initialFiveBrainsPaperBook(capital = FIVE_BRAINS_INITIAL_CAPITAL_EUR): FiveBrainsPaperBook {
  if (!Number.isFinite(capital) || capital <= 0) throw new Error("Capitale Five Brains PAPER non valido.");
  return {
    cash: roundMoney(capital),
    equity: roundMoney(capital),
    peakEquity: roundMoney(capital),
    maxDrawdownPct: 0,
    closedTrades: 0,
    wins: 0,
    grossProfit: 0,
    grossLoss: 0,
    position: null,
    lastCycleAt: null,
  };
}

const roundMoney = (value: number) => Number(value.toFixed(2));
const roundVolume = (value: number) => Number(value.toFixed(8));
const sign = (side: "buy" | "sell") => side === "buy" ? 1 : -1;

function validBar(value: FiveBrainsPaperBar): boolean {
  return Number.isFinite(value.time) && value.time > 0 &&
    [value.open, value.high, value.low, value.close].every(v => Number.isFinite(v) && v > 0) &&
    value.high >= Math.max(value.open, value.close, value.low) &&
    value.low <= Math.min(value.open, value.close, value.high);
}

export function atr14M5(bars: FiveBrainsPaperBar[], asOf: Date): number | null {
  const closed = bars.filter(validBar)
    .filter(bar => bar.time * 1000 + 5 * 60_000 <= asOf.getTime())
    .sort((a, b) => a.time - b.time);
  if (closed.length < FIVE_BRAINS_ATR_PERIOD + 1) return null;
  const latestClosedAt = closed.at(-1)!.time * 1000 + 5 * 60_000;
  if (asOf.getTime() - latestClosedAt > 10 * 60_000) return null;
  const selected = closed.slice(-(FIVE_BRAINS_ATR_PERIOD + 1));
  const ranges: number[] = [];
  for (let i = 1; i < selected.length; i += 1) {
    const bar = selected[i]!;
    const previousClose = selected[i - 1]!.close;
    ranges.push(Math.max(bar.high - bar.low, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose)));
  }
  const atr = ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
  return Number.isFinite(atr) && atr > 0 ? atr : null;
}

export function fiveBrainsPaperOpenPnl(position: FiveBrainsPaperPosition | null, bid: number, ask: number): number {
  if (!position) return 0;
  const mark = position.side === "buy" ? bid : ask;
  return roundMoney((mark - position.entry) * sign(position.side) * position.volume * position.pointValuePerLot);
}

export function advanceFiveBrainsPaper(input: {
  book: FiveBrainsPaperBook;
  market: FiveBrainsPaperMarket;
  signal: FiveBrainsPaperSignal;
  cycleAt: string;
  manualClose?: boolean;
}): { book: FiveBrainsPaperBook; trades: BertoSimulationTrade[]; phase: string; reason: string; atrM5: number | null } {
  const { market, signal } = input;
  const book = structuredClone(input.book);
  const marketSymbol = fiveBrainsMarket(market.symbol);
  if (book.position && fiveBrainsMarket(book.position.symbol) !== marketSymbol) {
    throw new Error("WAIT_MAPPING: il mercato ricevuto non corrisponde alla posizione Five Brains aperta.");
  }
  if (signal.symbol !== undefined && fiveBrainsMarket(signal.symbol) !== marketSymbol) {
    throw new Error("WAIT_MAPPING: segnale Five Brains relativo a un altro mercato.");
  }
  const cycleMs = Date.parse(input.cycleAt);
  const quoteMs = Date.parse(market.quoteAt);
  const observedMs = Date.parse(market.observedAt);
  if (!Number.isFinite(cycleMs) || !Number.isFinite(quoteMs) || !Number.isFinite(observedMs) ||
    Math.abs(Date.now() - observedMs) > 15_000 ||
    Math.abs(Date.now() - quoteMs) > AXI_MAX_QUOTE_AGE_MS || quoteMs > Date.now() + 1_000 ||
    ![market.bid, market.ask, market.pointValuePerLot, market.minimumLot, market.maximumLot, market.lotStep]
      .every(value => Number.isFinite(value) && value > 0) ||
    market.ask < market.bid || market.maximumLot < market.minimumLot) {
    throw new Error("WAIT_DATA: prezzo o contratto PAPER non verificato o scaduto.");
  }
  if (book.lastCycleAt && Date.parse(input.cycleAt) <= Date.parse(book.lastCycleAt)) {
    return { book, trades: [], phase: book.position ? "POSITION_OPEN" : "WAIT_SIGNAL",
      reason: "Ciclo duplicato ignorato; saldo e posizioni conservati.",
      atrM5: atr14M5(market.m5, new Date(quoteMs)) };
  }

  const spread = market.ask - market.bid;
  const atr = atr14M5(market.m5, new Date(quoteMs));
  const trades: BertoSimulationTrade[] = [];
  let closedThisCycle = false;

  const close = (position: FiveBrainsPaperPosition, price: number, at: string, reason: string) => {
    const exit = Number(price.toFixed(8));
    const netProfit = roundMoney((exit - position.entry) * sign(position.side) *
      position.volume * position.pointValuePerLot);
    const finalPnl = { at, netProfit };
    const pnlHistory = [...position.pnlHistory, finalPnl].slice(-10_000);
    const id = createHash("sha256").update(JSON.stringify([position.id, at, reason])).digest("hex");
    trades.push({
      id,
      group: position.id,
      symbol: fiveBrainsMarket(position.symbol),
      side: position.side,
      entry: position.entry,
      exit,
      volume: position.volume,
      netProfit,
      costs: 0,
      riskAmount: position.riskAmount,
      openedAt: position.openedAt,
      closedAt: at,
      reason: position.entryWithoutNews
        ? `${reason} · Avvio PAPER autorizzato senza notizie all'ingresso; cervello notizie in attesa, size ridotta.`
        : position.entryNewsPolicy === "PAPER_LATEST_AVAILABLE"
        ? `${reason} · Ingresso PAPER con ultima informazione pertinente disponibile; pubblicazione ${position.entryNewsPublishedAt ?? "non registrata"}. Nessun limite fisso di 6 ore; non implica notizia fresca.`
        : position.entryNewsPolicy === "PAPER_SINGLE_SOURCE"
        ? `${reason} · Ingresso PAPER con soglia notizie minima di 1 fonte; conferma indipendente non obbligatoria.`
        : reason,
      pnlHistory,
    });
    book.cash = roundMoney(book.cash + netProfit);
    book.closedTrades += 1;
    if (netProfit > 0) {
      book.wins += 1;
      book.grossProfit = roundMoney(book.grossProfit + netProfit);
    } else if (netProfit < 0) {
      book.grossLoss = roundMoney(book.grossLoss - netProfit);
    }
    book.position = null;
    closedThisCycle = true;
  };

  const position = book.position;
  if (input.manualClose) {
    if (position) {
      if (quoteMs <= Date.parse(position.openedAt)) {
        throw new Error("WAIT_QUOTE: serve un prezzo Axi successivo all'apertura della posizione.");
      }
      close(position, position.side === "buy" ? market.bid : market.ask, market.quoteAt, "MANUAL_CLOSE");
    }
    delete book.manualCloseRequestedAt;
    book.equity = roundMoney(book.cash);
    book.peakEquity = Math.max(book.peakEquity, book.equity);
    if (book.peakEquity > 0) {
      book.maxDrawdownPct = Math.max(book.maxDrawdownPct,
        Number(((book.peakEquity - book.equity) / book.peakEquity * 100).toFixed(2)));
    }
    book.lastCycleAt = input.cycleAt;
    return { book, trades, phase: "PAUSED",
      reason: "Posizione PAPER chiusa al prezzo Axi verificato; bot sospeso.", atrM5: atr };
  }
  // An entry quote cannot also be reused as exit evidence. Require a strictly
  // later verified quote before processing either candle stops or signal exits.
  if (position && quoteMs > Date.parse(position.openedAt)) {
    const bars = market.m1.filter(validBar).sort((a, b) => a.time - b.time);
    for (const bar of bars) {
      if (bar.time <= position.lastProcessedM1 || bar.time * 1000 + 60_000 > quoteMs ||
        bar.time * 1000 <= Date.parse(position.openedAt)) continue;
      const shortAskHigh = bar.high + spread;
      const stopHit = position.side === "buy" ? bar.low <= position.stop : shortAskHigh >= position.stop;
      position.lastProcessedM1 = bar.time;
      if (stopHit) {
        const gapPrice = position.side === "buy" ? bar.open : bar.open + spread;
        const exit = position.side === "buy"
          ? Math.min(position.stop, gapPrice)
          : Math.max(position.stop, gapPrice);
        close(position, exit, new Date((bar.time + 60) * 1000).toISOString(), "ATR14_M5_STOP");
        break;
      }
    }
    if (book.position) {
      const currentStopHit = position.side === "buy" ? market.bid <= position.stop : market.ask >= position.stop;
      if (currentStopHit) close(position, position.side === "buy" ? market.bid : market.ask, market.quoteAt, "ATR14_M5_STOP");
    }
    if (book.position && signal.ready) {
      const decision = signal.decision;
      const opposite = position.side === "buy" ? decision === "SELL" : decision === "BUY";
      if (opposite) {
        close(position, position.side === "buy" ? market.bid : market.ask, market.quoteAt, "OPPOSITE_SIGNAL");
      } else if (decision === "WAIT" || decision === "NO_TRADE") {
        close(position, position.side === "buy" ? market.bid : market.ask, market.quoteAt, "SIGNAL_HOLD");
      }
    }
  }

  const decision = signal.decision;
  let reason = signal.ready
    ? "Dati verificati; 5 Brains attende un segnale BUY o SELL."
    : signal.refreshPending
      ? "La valutazione 5 Brains è scaduta; attende il prossimo controllo completo. Nessun nuovo ingresso PAPER."
      : "5 Brains in attesa: dati o segnale non aggiornati o incompleti; nessun nuovo ingresso PAPER.";
  let phase = signal.ready ? "WAIT_SIGNAL" : signal.refreshPending ? "WAIT_REFRESH" : "WAIT_DATA";

  if (!book.position && !closedThisCycle && signal.ready && !signal.hardVeto &&
    (decision === "BUY" || decision === "SELL")) {
    const multiplier = Math.max(0, Math.min(1, signal.sizeMultiplier ?? 0));
    const riskBudget = Math.max(0, book.equity) * FIVE_BRAINS_RISK_PERCENT / 100 * multiplier;
    if (!atr) {
      phase = "WAIT_DATA";
      reason = "ATR(14) M5 non disponibile da barre native chiuse; nessuna size stimata.";
    } else if (riskBudget <= 0) {
      phase = "WAIT_RISK";
      reason = "Il controllo di rischio Five Brains ha azzerato la size.";
    } else {
      const riskPerLot = (atr + spread) * market.pointValuePerLot;
      const maxByRisk = riskPerLot > 0 ? riskBudget / riskPerLot : 0;
      const volume = roundVolume(Math.floor((Math.min(maxByRisk, market.maximumLot) + 1e-10) /
        market.lotStep) * market.lotStep);
      const entry = decision === "BUY" ? market.ask : market.bid;
      const stop = decision === "BUY" ? entry - atr : entry + atr;
      const riskAmount = roundMoney(volume * riskPerLot);
      if (volume < market.minimumLot || riskAmount > riskBudget + 0.01) {
        phase = "WAIT_RISK";
        reason = "Il lotto minimo MT5 supererebbe il limite di rischio del 2%; nessuna posizione aperta.";
      } else {
        const side = decision === "BUY" ? "buy" : "sell";
        const id = `five-brains-${marketSymbol}-${Date.parse(market.quoteAt)}-${side}`;
        const lastClosedM1 = market.m1.filter(validBar).filter(bar => bar.time * 1000 + 60_000 <= quoteMs)
          .sort((a, b) => a.time - b.time).at(-1)?.time ?? Math.floor(quoteMs / 1000);
        book.position = {
          id, symbol: marketSymbol, side, entry, stop, volume, pointValuePerLot: market.pointValuePerLot,
          riskAmount, openedAt: market.quoteAt, lastProcessedM1: lastClosedM1,
          pnlHistory: [{ at: market.quoteAt, netProfit: 0 }],
          ...(signal.newsPolicy ? { entryNewsPolicy: signal.newsPolicy } : {}),
          ...(signal.newsPublishedAt ? { entryNewsPublishedAt: signal.newsPublishedAt } : {}),
          ...(signal.newsPending ? { entryWithoutNews: true } : {}),
          ...(signal.learningProfile ? { learningProfile: signal.learningProfile } : {}),
        };
        phase = "POSITION_OPEN";
        reason = `Posizione virtuale ${decision} aperta su prezzo Axi DEMO verificato; stop ATR(14) M5, rischio massimo 2%.`;
      }
    }
  } else if (book.position) {
    phase = "POSITION_OPEN";
    reason = signal.ready
      ? "Posizione virtuale aperta; monitorata sul prezzo verificato, stop ATR(14) M5 e uscita su segnale opposto/HOLD."
      : signal.refreshPending
        ? "Posizione virtuale aperta; stop monitorato sui prezzi verificati mentre 5 Brains attende una nuova valutazione."
        : "Posizione virtuale aperta; segnale 5 Brains non aggiornato, stop monitorato sui prezzi verificati.";
  } else if (closedThisCycle) {
    phase = "WAIT_SIGNAL";
    reason = "Posizione virtuale chiusa; nessun rientro nello stesso ciclo.";
  } else if (signal.ready && signal.hardVeto) {
    phase = "WAIT_RISK";
    reason = "Un veto hard di Five Brains impedisce nuovi ingressi PAPER.";
  } else if (signal.ready && (decision === "WAIT" || decision === "NO_TRADE")) {
    phase = "WAIT_SIGNAL";
    reason = "Five Brains non propone un ingresso; il capitale resta invariato.";
  }

  const openPnl = fiveBrainsPaperOpenPnl(book.position, market.bid, market.ask);
  book.equity = roundMoney(book.cash + openPnl);
  book.peakEquity = Math.max(book.peakEquity, book.equity);
  if (book.peakEquity > 0) {
    book.maxDrawdownPct = Math.max(book.maxDrawdownPct,
      Number(((book.peakEquity - book.equity) / book.peakEquity * 100).toFixed(2)));
  }
  if (book.position) {
    const point = { at: market.quoteAt, netProfit: openPnl };
    const history = book.position.pnlHistory;
    const last = history.at(-1);
    if (!last || Date.parse(point.at) > Date.parse(last.at)) {
      book.position.pnlHistory = [...history, point].slice(-10_000);
    } else if (last.at === point.at) {
      book.position.pnlHistory = [...history.slice(0, -1), point];
    }
  }
  book.lastCycleAt = input.cycleAt;
  return { book, trades, phase, reason, atrM5: atr };
}
