import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, bertoSimulationTradesTable as ledger, bertoSimulationsTable as portfolios } from "@workspace/db";
import type { BertoSimulationTrade } from "@workspace/api-zod";
import { createDeviceAdapter } from "./broker/execution-device";
import { collectFiveBrainsFeeds } from "./fiveBrainsFeeds";
import { evaluateMasterDecision } from "./masterDecisionEngine";
import { fiveBrainsPaperReadiness } from "./fiveBrains-paper-readiness";
import { shouldAutoStartFiveBrains } from "./fiveBrainsEnrollment";
import { FIVE_BRAINS_PAPER_ID, initialFiveBrainsPaperBook, type FiveBrainsPaperSignal } from "./fiveBrains-paper-engine";
import { fiveBrainsSignalFreshness, shouldRefreshFiveBrains } from "./fiveBrainsSignalFreshness";
import { readBook, summary, runFiveBrainsPaperCycle } from "./fiveBrains-paper-service";
import { sharedMarketFeed } from "./shared-market-feed-service";
import { sharedMarketBrokerReader } from "./shared-market-broker-reader";
import { loadAndrea9Evidence } from "./andrea9-learning-evidence";
import { loadBerto11LearningEvidence } from "./berto11-learning";
import { fiveBrainsCandidates, type BrainCandidates } from "./fiveBrains-learning";
import type { RuleOutcome } from "./adaptive-paper-learning";
import { selectFiveBrainsMarket, fiveBrainsBrainSymbol, FIVE_BRAINS_MARKETS } from "./fiveBrains-markets";

type Portfolio = typeof portfolios.$inferSelect;
const identity = (user: string) => createHash("sha256").update(JSON.stringify([user, FIVE_BRAINS_PAPER_ID])).digest("hex");
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Same owner/account/device as the BERTO PAPER source. Never grants LIVE or copies BERTO signals. */
export async function configureSharedFiveBrains(input: {
  userId: string; deviceId: string; accountId: string; currency: string; enabled: boolean; onlyIfMissing?: boolean;
}) {
  if (input.currency !== "EUR") throw new Error("Five Brains richiede il capitale EUR approvato; manca un cambio verificato.");
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.userId}), 1191977125)`);
    const [old] = await tx.select().from(portfolios).where(and(eq(portfolios.userId, input.userId),
      eq(portfolios.strategyId, FIVE_BRAINS_PAPER_ID))).for("update");
    if (input.enabled && old && typeof (old.state as Record<string, unknown>).manualCloseRequestedAt === "string") {
      throw new Error("Attendi la conferma della chiusura prima di riavviare Five Brains.");
    }
    // Resume older idle books after the owner's request, but preserve a new explicit pause.
    if (input.onlyIfMissing && !shouldAutoStartFiveBrains(old)) return;
    if (old && (old.accountId !== input.accountId || old.deviceId !== input.deviceId || old.currency !== "EUR" ||
      old.initialCapital !== 5000)) throw new Error("Sorgente o capitale Five Brains cambiati; nessuna migrazione o reintegro automatico.");
    const values = { enabled: input.enabled, phase: input.enabled ? "WAIT_DATA" : "PAUSED",
      reason: input.enabled ? "Motore PAPER condiviso con BERTO; attendo fonti Five Brains verificate." : "Simulazione in pausa; storico conservato." };
    if (old) await tx.update(portfolios).set(values).where(eq(portfolios.id, old.id));
    else await tx.insert(portfolios).values({ id: identity(input.userId), userId: input.userId,
      strategyId: FIVE_BRAINS_PAPER_ID, deviceId: input.deviceId, accountId: input.accountId,
      currency: "EUR", initialCapital: 5000, state: initialFiveBrainsPaperBook(), ...values });
  });
}

export async function getSharedFiveBrains(userId: string) {
  const [row] = await db.select().from(portfolios).where(and(eq(portfolios.userId, userId),
    eq(portfolios.strategyId, FIVE_BRAINS_PAPER_ID)));
  if (!row) return null;
  const history = await db.select({ evidence: ledger.evidence }).from(ledger)
    .where(and(eq(ledger.userId, userId), eq(ledger.strategyId, FIVE_BRAINS_PAPER_ID)))
    .orderBy(desc(ledger.closedAt)).limit(100);
  const runtime = record(row.state) && record(row.state.runtime) ? row.state.runtime : {};
  return { ...summary(row, readBook(row.state)), runtime,
    trades: history.map(item => item.evidence as BertoSimulationTrade) };
}

export function sharedFiveBrainsSignal(runtime: Record<string, unknown>, enabled: boolean, now: number, hasOpen = false): FiveBrainsPaperSignal {
  const proposal = record(runtime.proposal) ? runtime.proposal : {};
  return {
    ...(typeof runtime.symbol === "string" ? { symbol: runtime.symbol } : {}),
    ...fiveBrainsSignalFreshness(runtime, enabled, now, hasOpen),
    decision: proposal.decision === "BUY" || proposal.decision === "SELL" ||
      proposal.decision === "WAIT" || proposal.decision === "NO_TRADE" ? proposal.decision : undefined,
    hardVeto: proposal.hardVeto === true,
    sizeMultiplier: typeof proposal.sizeMultiplier === "number" ? proposal.sizeMultiplier : 0,
    newsPending: runtime.newsPending === true,
    ...(runtime.newsPolicy === "PAPER_SINGLE_SOURCE" || runtime.newsPolicy === "PAPER_LATEST_AVAILABLE"
      ? { newsPolicy: runtime.newsPolicy, newsPublishedAt: record(runtime.evidence) &&
        record(runtime.evidence.news) && typeof runtime.evidence.news.observedAt === "string"
        ? runtime.evidence.news.observedAt : undefined } : {}),
  };
}

/** Called by the same leased, continuous PAPER worker as BERTO 2–10. */
export async function runSharedFiveBrains(row: Portfolio, lease: string, readMarket: (symbol: string) => Promise<unknown>) {
  const state = row.state as Record<string, unknown>;
  const symbol = selectFiveBrainsMarket(state as Parameters<typeof selectFiveBrainsMarket>[0]);
  const readSelectedMarket = () => readMarket(symbol);
  if (typeof state.manualCloseRequestedAt === "string") {
    const runtime = record(state.runtime) ? state.runtime : undefined;
    await runFiveBrainsPaperCycle({ userId: row.userId, accountId: row.accountId, symbol,
      accountCurrency: row.currency, cycleAt: new Date().toISOString(), lease, runtime, readMarket: readSelectedMarket,
      signal: { ready: false, symbol } });
    return;
  }
  const previousRuntime = record(state.runtime) ? state.runtime : {};
  const marketRuntimes = record(previousRuntime.marketRuntimes) ? previousRuntime.marketRuntimes : {};
  const scopedRuntime = record(marketRuntimes[symbol]) ? marketRuntimes[symbol] :
    symbol === "US500" && (!previousRuntime.symbol || previousRuntime.symbol === "US500") ? previousRuntime : {};
  let runtime: Record<string, unknown> = { ...scopedRuntime, symbol };
  delete runtime.marketRuntimes;
  const combinedRuntime = () => ({ ...runtime, markets: [...FIVE_BRAINS_MARKETS],
    scanNextSymbol: symbol === "US500" ? "NASDAQ" : "US500",
    marketRuntimes: { ...marketRuntimes, [symbol]: runtime } });
  let learningEvidence: RuleOutcome[] | undefined;
  let learningCandidates: BrainCandidates | undefined;
  if (shouldRefreshFiveBrains(runtime, Date.now())) {
    const attemptedAt = new Date().toISOString();
    try {
      const [comparison] = await db.select({ brokerSymbol: portfolios.brokerSymbol }).from(portfolios)
        .where(and(eq(portfolios.userId, row.userId), eq(portfolios.deviceId, row.deviceId),
          eq(portfolios.accountId, row.accountId), eq(portfolios.strategyId, "BERTO_NASDAQ_ASIA")));
      const adapter = sharedMarketBrokerReader(createDeviceAdapter(row.deviceId),
        { userId: row.userId, deviceId: row.deviceId, accountId: row.accountId, currency: row.currency },
        readSelectedMarket, sharedMarketFeed.read, () => new Date(),
        symbol === "US500" ? comparison?.brokerSymbol : undefined, fiveBrainsBrainSymbol(symbol));
      const paperHistory = await db.select({ closedAt: ledger.closedAt, evidence: ledger.evidence })
        .from(ledger).where(and(eq(ledger.userId, row.userId), eq(ledger.strategyId, FIVE_BRAINS_PAPER_ID)))
        .orderBy(desc(ledger.closedAt)).limit(100);
      const validatedPaperTrades = paperHistory.flatMap(item => {
        if (!record(item.evidence)) return [];
        const closedAt = item.evidence.closedAt;
        const netProfit = item.evidence.netProfit;
        return typeof closedAt === "string" && Number.isFinite(Date.parse(closedAt))
          && Date.parse(closedAt) === item.closedAt.getTime()
          && typeof netProfit === "number" && Number.isFinite(netProfit)
          ? [{ closedAt, netProfit }] : [];
      });
      const feeds = await collectFiveBrainsFeeds({ accountId: row.accountId, symbol: fiveBrainsBrainSymbol(symbol),
        comparisonSymbol: symbol === "US500" ? "NAS100" : "US500", horizon: "intraday", newsPolicy: "PAPER_LATEST_AVAILABLE",
        captureSpreadHistory: true,
        paperRisk: {
          observedAt: new Date().toISOString(),
          lastCycleAt: row.lastCycleAt?.toISOString() ?? null,
          maxDrawdownPct: record(row.state) && typeof row.state.maxDrawdownPct === "number"
            ? row.state.maxDrawdownPct : null,
          closedTrades: validatedPaperTrades,
          balance: typeof state.cash === "number" ? state.cash : undefined,
          equity: typeof state.equity === "number" ? state.equity : undefined,
          historyValid: validatedPaperTrades.length === paperHistory.length &&
            typeof state.closedTrades === "number" && state.closedTrades <= validatedPaperTrades.length,
        },
      }, adapter, Date.now());
      // Scoped read-only evidence. Its failure must not interrupt protective position management.
      let learningIssue: string | null = null;
      try {
        const evidence = await loadAndrea9Evidence({
          userId: row.userId, deviceId: row.deviceId, accountId: row.accountId,
        }, new Date().toISOString());
        learningEvidence = evidence.truncated ? [] : evidence.outcomes;
        if (evidence.truncated) learningIssue = "Storico BERTO parziale: nessuna validazione o trasferimento da campione incompleto.";
      } catch {
        learningEvidence = [];
        learningIssue = "Storico BERTO temporaneamente indisponibile; esplorazione PAPER autonoma e nuovo tentativo automatico.";
      }
      if (symbol === "US500") {
        try {
          const berto11 = await loadBerto11LearningEvidence(row.userId, new Date().toISOString());
          learningEvidence = [...(learningEvidence ?? []), ...berto11.outcomes];
        } catch {
          learningIssue = [learningIssue, "Esiti BERTO11 PAPER non disponibili per questo ciclo."]
            .filter(Boolean).join(" ");
        }
      }
      const permission = fiveBrainsPaperReadiness(feeds);
      const baseline = permission.ready ? evaluateMasterDecision({ ...feeds.input, feedEvidence: feeds.evidence },
        { mode: "PAPER", profile: "baseline", allowMissingNews: true,
          allowMissingMacroCalendar: permission.macroCalendarPending,
          allowMissingFundamental: permission.fundamentalPending }) : null;
      // PAPER may experiment without unavailable macro-calendar/fundamental
      // inputs; their scores stay absent and those feeds are retried automatically.
      learningCandidates = permission.ready ? fiveBrainsCandidates({
        ...feeds.input, feedEvidence: feeds.evidence,
      }, learningEvidence ?? [], new Date().toISOString(), true, symbol, {
        allowMissingMacroCalendar: permission.macroCalendarPending,
        allowMissingFundamental: permission.fundamentalPending,
      }) : undefined;
      const excluded = new Set(permission.excludedBrains);
      runtime = { symbol, attemptedAt, evaluatedAt: new Date().toISOString(),
        newsPolicy: "PAPER_LATEST_AVAILABLE",
        newsOptionalInPaper: true, paperOptionalFeedsActive: true,
        newsPending: permission.newsPending, macroCalendarPending: permission.macroCalendarPending,
        fundamentalPending: permission.fundamentalPending, excludedBrains: permission.excludedBrains,
        ready: permission.ready && !!baseline, evidence: feeds.evidence,
        riskChecks: feeds.riskChecks,
        brainReadiness: Object.fromEntries([
          ["technical", ["technical"]], ["macroNews", ["macroCalendar", "news"]],
          ["fundamental", ["fundamentals"]], ["statistical", ["statistical"]], ["safety", ["account"]],
        ].map(([brain, names]) => [brain, {
          ready: brain === "macroNews" ? !permission.macroNewsPending
            : brain === "fundamental" ? !permission.fundamentalPending
            : (names as string[]).every(name => feeds.evidence[name as keyof typeof feeds.evidence].health === "OK"),
          excluded: excluded.has(brain as string),
          inputs: (names as string[]).map(name => ({ name, ...feeds.evidence[name as keyof typeof feeds.evidence] })),
          authorization: "PAPER_READ_ONLY",
        }])),
        learningCandidates, learningIssue,
        proposal: baseline,
        reason: baseline ? permission.optionalFeedsPending
          ? "PAPER sperimentale: i cervelli con fonti mancanti sono esclusi e la size è dimezzata. Le fonti vengono ricontrollate e reintegrate automaticamente quando verificate."
          : "PAPER autorizzato: tutti i cinque cervelli contribuiscono alla valutazione."
          : Object.entries(feeds.evidence).filter(([, v]) => v.health !== "OK")
          .map(([name, v]) => `${name}: ${v.detail ?? v.health}`).join(" | ") };
    } catch (error) {
      runtime = { symbol, attemptedAt, evaluatedAt: new Date().toISOString(), ready: false,
        newsPolicy: "PAPER_LATEST_AVAILABLE",
        reason: error instanceof Error ? error.message : "Fonti Five Brains non disponibili." };
    }
    // Persist diagnostics even when the subsequent market read fails. Never overwrite the book here.
    await db.update(portfolios).set({ state: sql`jsonb_set(${portfolios.state}, '{runtime}', ${JSON.stringify(combinedRuntime())}::jsonb, true)` })
      .where(and(eq(portfolios.id, row.id), eq(portfolios.leaseOwner, lease), sql`${portfolios.leaseUntil} > now()`));
  }
  await runFiveBrainsPaperCycle({ userId: row.userId, accountId: row.accountId, symbol,
    accountCurrency: row.currency, cycleAt: new Date().toISOString(), lease, runtime: combinedRuntime(), readMarket: readSelectedMarket,
    learningEvidence, learningCandidates: learningCandidates ?? (record(runtime.learningCandidates)
      ? runtime.learningCandidates as BrainCandidates : undefined),
    signal: sharedFiveBrainsSignal(runtime, row.enabled, Date.now(), !!readBook(row.state).position) });
}
