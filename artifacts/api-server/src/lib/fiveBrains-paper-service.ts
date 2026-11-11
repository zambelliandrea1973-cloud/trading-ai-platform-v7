import { createHash } from "node:crypto";
import { failedBotData, readBotDataHealth, verifiedBotData, type BotDataHealth } from "./bot-data-health";
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  bertoDemoRunsTable,
  bertoSimulationsTable,
  bertoSimulationTradesTable,
} from "@workspace/db";
import { resolveOwnerExecutionDevice } from "./broker/execution-device";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { Mt5OutboundService } from "./broker/outbound-store";
import { createSharedBertoFeed } from "./berto-shared-feed";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";
import { advanceFiveBrainsLearning, learnedFiveBrainsSignal, recordFiveBrainsOutcome,
  fiveBrainsLearningSummary, type FiveBrainsLearning, type BrainCandidates } from "./fiveBrains-learning";
import type { RuleOutcome } from "./adaptive-paper-learning";
import { fiveBrainsMarket } from "./fiveBrains-markets";
import {
  advanceFiveBrainsPaper,
  FIVE_BRAINS_INITIAL_CAPITAL_EUR,
  FIVE_BRAINS_PAPER_ID,
  initialFiveBrainsPaperBook,
  type FiveBrainsPaperBar,
  type FiveBrainsPaperBook,
  type FiveBrainsPaperMarket,
  type FiveBrainsPaperSignal,
} from "./fiveBrains-paper-engine";

const transport = new Mt5OutboundService(mt5OutboundStore);
const sharedFeed = createSharedBertoFeed((deviceId, path, timeout) => transport.request(deviceId, path, timeout));
const portfolioId = (userId: string) =>
  createHash("sha256").update(JSON.stringify([userId, FIVE_BRAINS_PAPER_ID])).digest("hex");
const PAPER_LOCK_KEY = 1_191_977_125;

type PaperPortfolio = typeof bertoSimulationsTable.$inferSelect;
type PaperPosition = FiveBrainsPaperBook["position"];

export type FiveBrainsPaperSummary = {
  dataHealth?: BotDataHealth;
  enabled: boolean;
  phase: string;
  reason: string | null;
  initialCapital: number;
  currency: string;
  balance: number;
  equity: number;
  openPnl: number;
  netProfit: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  closedTrades: number;
  winRatePct: number | null;
  riskAtStop: number | null;
  position: null | {
    symbol: string;
    side: "buy" | "sell";
    entry: number;
    stop: number;
    volume: number;
    riskAmount: number;
    openedAt: string;
    openPnl: number;
  };
  lastCycleAt: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

export function readBook(value: unknown): FiveBrainsPaperBook {
  if (!isRecord(value)) throw new Error("Stato Five Brains PAPER non valido; nessun reset automatico del capitale.");
  const numbers = ["cash", "equity", "peakEquity", "maxDrawdownPct", "closedTrades", "wins", "grossProfit", "grossLoss"];
  if (numbers.some(key => typeof value[key] !== "number" || !Number.isFinite(value[key]))) {
    throw new Error("Stato Five Brains PAPER non valido; nessun reset automatico del capitale.");
  }
  const rawPosition = value.position;
  let position: PaperPosition = null;
  if (rawPosition !== null) {
    if (!isRecord(rawPosition) || !["buy", "sell"].includes(String(rawPosition.side)) ||
      !["entry", "stop", "volume", "pointValuePerLot", "riskAmount", "lastProcessedM1"].every(key =>
        typeof rawPosition[key] === "number" && Number.isFinite(rawPosition[key])) ||
      typeof rawPosition.id !== "string" || typeof rawPosition.openedAt !== "string" ||
      !Array.isArray(rawPosition.pnlHistory)) {
      throw new Error("Posizione Five Brains PAPER non valida; nessuna modifica automatica.");
    }
    position = rawPosition as unknown as NonNullable<PaperPosition>;
    fiveBrainsMarket(position.symbol);
  }
  return {
    cash: value.cash as number,
    equity: value.equity as number,
    peakEquity: value.peakEquity as number,
    maxDrawdownPct: value.maxDrawdownPct as number,
    closedTrades: value.closedTrades as number,
    wins: value.wins as number,
    grossProfit: value.grossProfit as number,
    grossLoss: value.grossLoss as number,
    position,
    lastCycleAt: typeof value.lastCycleAt === "string" ? value.lastCycleAt : null,
    ...(typeof value.manualCloseRequestedAt === "string" ? { manualCloseRequestedAt: value.manualCloseRequestedAt } : {}),
  };
}

export function summary(row: PaperPortfolio, book: FiveBrainsPaperBook, reason = row.reason): FiveBrainsPaperSummary {
  const position = book.position;
  const openPnl = position ? book.equity - book.cash : 0;
  const netProfit = book.cash - row.initialCapital;
  return {
    dataHealth: readBotDataHealth(row.state),
    enabled: row.enabled,
    phase: row.phase,
    reason,
    initialCapital: row.initialCapital,
    currency: row.currency,
    balance: book.cash,
    equity: book.equity,
    openPnl,
    netProfit,
    netReturnPct: row.initialCapital > 0 ? netProfit / row.initialCapital * 100 : 0,
    maxDrawdownPct: book.maxDrawdownPct,
    closedTrades: book.closedTrades,
    winRatePct: book.closedTrades > 0 ? book.wins / book.closedTrades * 100 : null,
    riskAtStop: position?.riskAmount ?? null,
    position: position ? {
      symbol: fiveBrainsMarket(position.symbol),
      side: position.side,
      entry: position.entry,
      stop: position.stop,
      volume: position.volume,
      riskAmount: position.riskAmount,
      openedAt: position.openedAt,
      openPnl,
    } : null,
    lastCycleAt: row.lastCycleAt?.toISOString() ?? null,
  };
}

function parseBars(raw: unknown): FiveBrainsPaperBar[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(value => {
    if (!isRecord(value) || !positive(value.time) ||
      ![value.open, value.high, value.low, value.close].every(positive)) return [];
    return [{
      time: value.time,
      open: value.open as number,
      high: value.high as number,
      low: value.low as number,
      close: value.close as number,
    }];
  });
}

function parseMarket(
  raw: unknown,
  accountId: string,
  accountCurrency: string,
  cycleNow: Date,
  symbol = "US500",
): { market: FiveBrainsPaperMarket; brokerSymbol: string } {
  if (!isRecord(raw) || raw.accountId !== accountId || raw.environment !== "DEMO" ||
    raw.readOnly !== true || raw.currency !== accountCurrency ||
    typeof raw.observedAt !== "string" || !Number.isFinite(Date.parse(raw.observedAt)) ||
    !positive(raw.quoteTime) || !positive(raw.bid) || !positive(raw.ask) ||
    !positive(raw.pointValue) || !positive(raw.minimumLot) || !positive(raw.maximumLot) ||
    !positive(raw.lotStep) || typeof raw.brokerSymbol !== "string" || raw.ask < raw.bid) {
    throw new Error("WAIT_DATA: bridge o contratto di mercato non verificato per Five Brains PAPER.");
  }
  if (accountCurrency !== "EUR") {
    throw new Error(`WAIT_DATA: capitale PAPER in EUR, conto DEMO in ${accountCurrency}; manca un cambio verificato.`);
  }
  const observedMs = Date.parse(raw.observedAt);
  const quoteAt = new Date(axiServerTimestampToUtc(new Date(raw.quoteTime * 1000).toISOString()));
  if (!Number.isFinite(quoteAt.getTime()) || Math.abs(cycleNow.getTime() - observedMs) > 15_000 ||
    Math.abs(cycleNow.getTime() - quoteAt.getTime()) > AXI_MAX_QUOTE_AGE_MS || quoteAt.getTime() > cycleNow.getTime() + 1_000) {
    throw new Error("WAIT_DATA: quotazione o stato MT5 non aggiornato; nessun fill PAPER creato.");
  }
  const bars = isRecord(raw.bars) ? raw.bars : {};
  return {
    brokerSymbol: raw.brokerSymbol,
    market: {
      symbol: fiveBrainsMarket(symbol),
      observedAt: raw.observedAt,
      quoteAt: quoteAt.toISOString(),
      bid: raw.bid,
      ask: raw.ask,
      pointValuePerLot: raw.pointValue,
      minimumLot: raw.minimumLot,
      maximumLot: raw.maximumLot,
      lotStep: raw.lotStep,
      m1: parseBars(bars.m1).map(bar => ({ ...bar, time: Date.parse(axiServerTimestampToUtc(new Date(bar.time * 1000).toISOString())) / 1000 })),
      m5: parseBars(bars.m5).map(bar => ({ ...bar, time: Date.parse(axiServerTimestampToUtc(new Date(bar.time * 1000).toISOString())) / 1000 })),
    },
  };
}

async function lockPortfolio<T>(userId: string, operation: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), ${PAPER_LOCK_KEY})`);
    return operation(tx);
  });
}

export async function runFiveBrainsPaperCycle(input: {
  userId: string;
  accountId: string;
  symbol: string;
  cycleAt: string;
  accountCurrency?: string | null;
  signal: FiveBrainsPaperSignal;
  readMarket?: () => Promise<unknown>;
  runtime?: Record<string, unknown>;
  lease?: string;
  learningEvidence?: RuleOutcome[];
  learningCandidates?: BrainCandidates;
}): Promise<FiveBrainsPaperSummary | null> {
  const cycleDate = new Date(input.cycleAt);
  const symbol = fiveBrainsMarket(input.symbol);
  if (!Number.isFinite(cycleDate.getTime())) throw new Error("Orario del ciclo Five Brains non valido.");

  const [main] = await db.select().from(bertoDemoRunsTable).where(and(
    eq(bertoDemoRunsTable.userId, input.userId),
    eq(bertoDemoRunsTable.strategyId, "BERTO_GOLDEN_SETUP"),
  ));
  if (main && main.accountId !== input.accountId) {
    throw new Error("WAIT_DATA: il conto Five Brains non coincide con il conto DEMO verificato.");
  }
  const binding = main ?? await resolveOwnerExecutionDevice(input.userId);
  const device = binding ? await mt5OutboundStore.getDevice(binding.deviceId) : null;
  if (!device || device.clerkUserId !== input.userId || device.status !== "paired") {
    throw new Error("WAIT_DATA: bridge DEMO non associato all'utente proprietario.");
  }
  const accountCurrency = input.accountCurrency ?? (isRecord(main?.state) && typeof main.state.currency === "string"
    ? main.state.currency : undefined);
  if (!accountCurrency) return null;

  const id = portfolioId(input.userId);
  const row = await lockPortfolio(input.userId, async tx => {
    const [existing] = await tx.select().from(bertoSimulationsTable).where(and(
      eq(bertoSimulationsTable.userId, input.userId),
      eq(bertoSimulationsTable.strategyId, FIVE_BRAINS_PAPER_ID),
    )).for("update");
    if (existing) {
      if (existing.accountId !== input.accountId || existing.deviceId !== device.deviceId ||
        existing.initialCapital !== FIVE_BRAINS_INITIAL_CAPITAL_EUR || existing.currency !== "EUR") {
        throw new Error("Il portafoglio Five Brains PAPER esistente non coincide con il conto o il capitale assegnato; nessun reset eseguito.");
      }
      return existing;
    }
    const initialBook = initialFiveBrainsPaperBook();
    const [created] = await tx.insert(bertoSimulationsTable).values({
      id, userId: input.userId, strategyId: FIVE_BRAINS_PAPER_ID,
      deviceId: device.deviceId, accountId: input.accountId, brokerSymbol: null,
      enabled: true, initialCapital: FIVE_BRAINS_INITIAL_CAPITAL_EUR, currency: "EUR",
      commissionPerLot: 0, slippagePoints: 0, phase: "WAIT_DATA",
      reason: "Portafoglio PAPER indipendente da BERTO 1; in attesa di quotazione e contratto verificati.",
      state: initialBook,
    }).returning();
    if (!created) throw new Error("Impossibile inizializzare il portafoglio Five Brains PAPER.");
    return created;
  });

  if (accountCurrency !== "EUR") {
    const reason = `WAIT_DATA: capitale virtuale in EUR, conto DEMO in ${accountCurrency}; nessuna conversione verificata.`;
    const state = { ...(row.state as Record<string, unknown>), dataHealth: failedBotData(row.state, reason) };
    await db.update(bertoSimulationsTable).set({ phase: "WAIT_DATA", reason, state })
      .where(eq(bertoSimulationsTable.id, row.id));
    return summary({ ...row, phase: "WAIT_DATA", reason, state }, readBook(state), reason);
  }

  let market: FiveBrainsPaperMarket;
  let brokerSymbol: string;
  try {
    const raw = await (input.readMarket ? input.readMarket() : sharedFeed.snapshot({
      deviceId: device.deviceId,
      accountId: input.accountId,
      currency: accountCurrency,
      strategyId: "FIVE_BRAINS_PAPER",
      symbol,
      brokerSymbol: readBook(row.state).position && fiveBrainsMarket(readBook(row.state).position!.symbol) === symbol
        ? row.brokerSymbol : null,
    }));
    const parsed = parseMarket(raw, input.accountId, accountCurrency, new Date(), symbol);
    market = parsed.market;
    brokerSymbol = parsed.brokerSymbol;
  } catch (error) {
    if (input.lease) throw error;
    const reason = error instanceof Error ? error.message : "WAIT_DATA: feed MT5 Five Brains non disponibile.";
    await db.update(bertoSimulationsTable).set({ phase: "WAIT_DATA", reason })
      .where(eq(bertoSimulationsTable.id, row.id));
    return summary({ ...row, phase: "WAIT_DATA", reason }, readBook(row.state), reason);
  }

  return lockPortfolio(input.userId, async tx => {
    const [current] = await tx.select().from(bertoSimulationsTable).where(and(
      eq(bertoSimulationsTable.userId, input.userId),
      eq(bertoSimulationsTable.strategyId, FIVE_BRAINS_PAPER_ID),
    )).for("update");
    if (!current) throw new Error("Portafoglio Five Brains PAPER non disponibile.");
    const book = readBook(current.state);
    if (input.lease && (current.leaseOwner !== input.lease || !current.leaseUntil ||
      current.leaseUntil.getTime() <= Date.now())) throw new Error("Lease PAPER Five Brains scaduta.");
    const closePending = typeof (current.state as Record<string, unknown>).manualCloseRequestedAt === "string";
    if (!closePending && current.lastCycleAt && current.lastCycleAt.getTime() >= cycleDate.getTime()) {
      return summary(current, book);
    }
    // Pause prevents new entries, while verified exits and protective stops still run.
    const baseSignal = closePending ? { ready: false }
      : current.enabled || book.position ? input.signal : { ...input.signal, ready: false };
    const stored = current.state as Record<string, unknown>;
    const learningByMarket = isRecord(stored.learningByMarket)
      ? stored.learningByMarket as Record<string, FiveBrainsLearning> : {};
    const legacyLearning = stored.learning as FiveBrainsLearning | undefined;
    const previousLearning = learningByMarket[symbol] ?? (symbol === "US500" ? legacyLearning : undefined);
    const learning = current.enabled && !closePending && (previousLearning ||
      input.learningCandidates || input.learningEvidence !== undefined) ? advanceFiveBrainsLearning({
      previous: previousLearning, market, at: input.cycleAt, source: input.learningEvidence,
      candidates: input.learningCandidates, ready: baseSignal.ready,
      exitSignal: baseSignal,
    }) : previousLearning;
    const signal = !book.position && learning && !closePending
      ? learnedFiveBrainsSignal(baseSignal, learning, input.learningCandidates) : baseSignal;
    const advanced = advanceFiveBrainsPaper({ book, market, signal, cycleAt: input.cycleAt, manualClose: closePending });
    if (learning) for (const trade of advanced.trades) {
      recordFiveBrainsOutcome(learning, { ...trade, symbol: trade.symbol }, book.position?.learningProfile ?? "baseline");
    }
    const runtime = { ...(input.runtime ?? (isRecord(current.state) && isRecord(current.state.runtime)
      ? current.state.runtime : {})), adaptiveLearning: fiveBrainsLearningSummary(learning),
      entryProposal: learning && input.learningCandidates ? input.learningCandidates[learning.selection.profile] : null };
    const [updated] = await tx.update(bertoSimulationsTable).set({
      state: { ...advanced.book, dataHealth: verifiedBotData(current.state, market.quoteAt, advanced.phase),
        ...(legacyLearning ? { learning: legacyLearning } : {}),
        ...(learning && symbol === "US500" ? { learning } : {}),
        learningByMarket: { ...learningByMarket, ...(learning ? { [symbol]: learning } : {}) }, runtime },
      brokerSymbol,
      phase: closePending ? "PAUSED" : current.enabled ? advanced.phase : advanced.book.position ? "PAUSING" : "PAUSED",
      reason: closePending ? advanced.reason
        : current.enabled ? advanced.reason : "Simulazione in pausa; nessun nuovo ingresso. Storico conservato.",
      lastCycleAt: cycleDate,
      leaseOwner: null,
      leaseUntil: null,
    }).where(eq(bertoSimulationsTable.id, current.id)).returning();
    if (!updated) throw new Error("Aggiornamento del portafoglio Five Brains PAPER non confermato.");
    for (const trade of advanced.trades) {
      await tx.insert(bertoSimulationTradesTable).values({
        id: trade.id,
        userId: input.userId,
        strategyId: FIVE_BRAINS_PAPER_ID,
        closedAt: new Date(trade.closedAt),
        evidence: trade,
      }).onConflictDoNothing();
    }
    const updatedBook = readBook(updated.state);
    return summary(updated, updatedBook);
  });
}
