import { failedBotData, readBotDataHealth, verifiedBotData } from "./bot-data-health";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, bertoSimulationsTable as portfolios, andrea9EventsTable as journal,
  mt5SharedMarketFeedsTable as marketFeeds } from "@workspace/db";
import { source, sharedFeed } from "./berto-simulation-service";
import { loadBertoLearningContext } from "./berto-learning";
import { initialLearning, observeAlternatives, learnedAssessment, profileParams, updateSourceLearning } from "./andrea9-learning";
import { PAPER_ADOPTION_BATCH_SIZE, PAPER_ADOPTION_THRESHOLD } from "./adaptive-paper-learning";
import { loadAndrea9Evidence } from "./andrea9-learning-evidence";
import { resolveSharedSymbol } from "./berto-shared-feed";
import { sharedMarketFeed } from "./shared-market-feed-service";
import { createSampleDrivenRunner, paperConsumerRetryAt } from "./sample-driven-runner";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { axiClosedSessionReason, shouldDeferAxiEntryReads } from "./axi-trading-hours";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";
import { hasStrategyEntitlement } from "./strategyEntitlements";
import { logger } from "./logger";
import { hydrateMarketFeed } from "./shared-market-feed-storage";
import { createDeviceAdapter } from "./broker/execution-device";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { ANDREA9_ID, Andrea9Parameters, DEFAULT_ANDREA9, initialAndrea9, assessAndrea9, assertBars, correlation,
  manageAndrea9, markAndrea9, event, digest, round, type Book, type Bar, type Event } from "./andrea9-engine";
import { simulateAndrea9Position } from "./andrea9-position-forecast";

const identity = (user: string) => digest([user, ANDREA9_ID]);
const positive = z.number().positive().finite();
const rawBar = z.object({ time: positive, open: positive, high: positive, low: positive, close: positive });
const proof = z.object({ ready: z.boolean(), reason: z.string().nullable().optional(), entry: positive.optional(),
  stop: positive.optional(), volume: positive.optional(), lossAtStop: z.number().nonnegative().optional(),
  riskAmount: z.number().nonnegative().nullable().optional(), margin: positive.nullable().optional(),
  swapPerLotPerDay: z.number().nonnegative().optional() });
const snapshotSchema = z.object({
  source: z.literal("MT5_NATIVE_STATISTICAL_V1"), environment: z.literal("DEMO"), readOnly: z.literal(true),
  accountId: z.string(), currency: z.literal("EUR"), brokerSymbol: z.string().min(1), observedAt: z.string(),
  quoteTime: positive, bid: positive, ask: positive, pointValue: positive, atr: positive,
  accountEquity: positive, accountBalance: positive, freeMargin: positive,
  nativeRisk: z.number().nonnegative(), nativeProtected: z.boolean(), exposureSymbols: z.array(z.string()),
  minimumLot: positive, maximumLot: positive, lotStep: positive, riskBudget: positive,
  riskChecks: z.object({ buy: proof, sell: proof }),
  bars: z.object({ m1: z.array(rawBar), h1: z.array(rawBar), h4: z.array(rawBar) }),
});
type Scope = { accountId: string; brokerSymbol: string };
type ResearchFeedSnapshot = {
  strategySymbol: "US500" | "NASDAQ";
  status: "VERIFIED" | "UNAVAILABLE" | "CONTRACT_MISMATCH" | "INVALID";
  h1Start: string | null;
  h4Start: string | null;
};
export function classifyAndrea9ResearchHistory(snapshots: ResearchFeedSnapshot[]) {
  const verified = snapshots.some((snapshot) => snapshot.status === "VERIFIED");
  return verified
    ? { status: "INSUFFICIENT_HISTORY" as const, reason: "RECENT_FEED_ONLY_ARCHIVE_NOT_QUERIED" }
    : { status: "NOT_RUN" as const, reason: "NO_VERIFIED_DATASET" };
}
export function validateAndrea9Snapshot(raw: unknown, scope: Scope, now: number) {
  const s = snapshotSchema.parse(raw);
  const quoteAt = axiServerTimestampToUtc(new Date(s.quoteTime * 1000).toISOString());
  if (s.accountId !== scope.accountId || s.brokerSymbol !== scope.brokerSymbol || s.ask < s.bid ||
    s.maximumLot < s.minimumLot) throw new Error("WAIT_IDENTITY: conto o contratto Andrea9 non verificati.");
  const quoteAge = now - Date.parse(quoteAt), observedAge = now - Date.parse(s.observedAt);
  if (!Number.isFinite(observedAge) || quoteAge < -1000 || quoteAge > AXI_MAX_QUOTE_AGE_MS || observedAge < -1000 || observedAge > 15000) {
    throw new Error(`WAIT_QUOTE: Andrea9 richiede un tick Axi entro ${AXI_MAX_QUOTE_AGE_MS / 1000} secondi.`);
  }
  const bars = Object.fromEntries(Object.entries(s.bars).map(([key, values]) => [key,
    values.map(({ time, ...bar }) => ({ ...bar, timestamp: axiServerTimestampToUtc(new Date(time * 1000).toISOString()) }))])) as Record<"m1" | "h1" | "h4", Bar[]>;
  for (const [frame, duration] of [["m1", 60000], ["h1", 3600000], ["h4", 14400000]] as const) {
    // The terminal tick, not just wall time, must prove that each bar is closed.
    assertBars(bars[frame], duration, Math.min(now, Date.parse(quoteAt)));
  }
  if (now - Date.parse(bars.m1.at(-1)!.timestamp) > 120000) throw new Error("WAIT_HISTORY: M1 recente mancante.");
  return { ...s, ...bars, quoteAt };
}

type ArchiveProbeAdapter = Pick<ReturnType<typeof createDeviceAdapter>,
  "getAccountSnapshot" | "resolveBrokerSymbol" | "getNativeCandlesWithVerifiedSymbol">;
type ArchiveProbeDependencies = {
  source: (userId: string) => Promise<{
    device: { deviceId: string };
    main: { accountId: string; state: unknown } | null;
  }>;
  adapterForDevice: (deviceId: string) => ArchiveProbeAdapter;
  getDevice: (deviceId: string) => Promise<{ clerkUserId: string; status: string } | undefined>;
};
/** Owner-authorized, read-only probe of native rates near five years of history. */
export async function checkAndrea9ResearchArchive(user: string, deps: ArchiveProbeDependencies = {
  source, adapterForDevice: createDeviceAdapter, getDevice: mt5OutboundStore.getDevice.bind(mt5OutboundStore),
}) {
  const { device, main } = await deps.source(user);
  if (!main || (main.state as { currency?: string }).currency !== "EUR") {
    throw new Error("Axi DEMO EUR source not verified.");
  }
  const adapter = deps.adapterForDevice(device.deviceId);
  const account = await adapter.getAccountSnapshot();
  if (account.accountIdentityVerified !== true || account.accountEnvironment !== "DEMO" ||
    account.terminalType !== "MT5" || account.currency !== "EUR" ||
    account.externalAccountId !== main.accountId) {
    throw new Error("Owner-bound Axi DEMO EUR MT5 identity mismatch.");
  }
  const requiredFrom = new Date();
  requiredFrom.setUTCFullYear(requiredFrom.getUTCFullYear() - 5);
  requiredFrom.setUTCDate(requiredFrom.getUTCDate() - 7);
  while (requiredFrom.getUTCDay() !== 5) requiredFrom.setUTCDate(requiredFrom.getUTCDate() + 1);
  requiredFrom.setUTCHours(16, 0, 0, 0);
  const from = requiredFrom.toISOString();
  const to = new Date(requiredFrom.getTime() + 6 * 24 * 60 * 60 * 1000).toISOString();
  const series = [];
  for (const [strategySymbol, requiredBrokerSymbol] of [["US500", "US500"], ["NASDAQ", "USTECH"]] as const) {
    for (const timeframe of ["H1", "H4"] as const) {
      let verifiedBrokerSymbol: string | null = null;
      try {
        const mapping = await adapter.resolveBrokerSymbol(account.externalAccountId!, strategySymbol, timeframe);
        verifiedBrokerSymbol = mapping.brokerSymbol;
        if (verifiedBrokerSymbol !== requiredBrokerSymbol) {
          series.push({ strategySymbol, requiredBrokerSymbol, verifiedBrokerSymbol, timeframe,
            status: "CONTRACT_MISMATCH" as const, candleCount: null, actualStart: null, actualEnd: null });
          continue;
        }
        const bars = await adapter.getNativeCandlesWithVerifiedSymbol({
          accountId: account.externalAccountId!, symbol: strategySymbol, timeframe, from, to,
        }, mapping);
        assertBars(bars, timeframe === "H1" ? 3_600_000 : 14_400_000, Date.now());
        series.push({ strategySymbol, requiredBrokerSymbol, verifiedBrokerSymbol, timeframe,
          status: "AVAILABLE" as const, candleCount: bars.length,
          actualStart: bars[0]?.timestamp ?? null, actualEnd: bars.at(-1)?.timestamp ?? null });
      } catch {
        series.push({ strategySymbol, requiredBrokerSymbol, verifiedBrokerSymbol, timeframe,
          status: "READ_FAILED" as const, candleCount: null, actualStart: null, actualEnd: null });
      }
    }
  }
  const currentDevice = await deps.getDevice(device.deviceId);
  if (!currentDevice || currentDevice.clerkUserId !== user || currentDevice.status !== "paired") {
    throw new Error("Owner-bound MT5 device changed during archive check.");
  }
  const available = series.filter(item => item.status === "AVAILABLE").length;
  return {
    checkedAt: new Date().toISOString(), requestedFrom: from, requestedTo: to,
    status: available === series.length ? "AVAILABLE" as const : available ? "PARTIAL" as const : "UNAVAILABLE" as const,
    series,
  };
}
type Market = ReturnType<typeof validateAndrea9Snapshot>;
type Portfolio = typeof portfolios.$inferSelect;
export const Andrea9Control = z.object({
  action: z.enum(["start", "pause", "configure", "close"]),
  params: Andrea9Parameters.partial().optional(),
}).strict().refine(v => v.action === "configure" || v.params === undefined, "Parametri modificabili solo in configurazione.");

export async function controlAndrea9(user: string, input: z.infer<typeof Andrea9Control>, onlyIfMissing = false,
  deps = { source, entitled: hasStrategyEntitlement }) {
  const oldRows = await db.select().from(portfolios).where(and(eq(portfolios.userId, user), eq(portfolios.strategyId, ANDREA9_ID)));
  if (onlyIfMissing && oldRows.length) return;
  if (input.action === "close") {
    await db.transaction(async tx => {
      const [row] = await tx.select().from(portfolios).where(and(eq(portfolios.userId, user),
        eq(portfolios.strategyId, ANDREA9_ID))).for("update");
      if (!row) throw new Error("Andrea9 non ha una posizione disponibile da chiudere.");
      const state = row.state as Book & { manualCloseRequestedAt?: string };
      if (!state.position) throw new Error("Non risulta una posizione Andrea9 attiva da chiudere.");
      if (state.manualCloseRequestedAt) return;
      await tx.update(portfolios).set({
        enabled: false,
        state: { ...state, manualCloseRequestedAt: new Date().toISOString() },
        phase: "CLOSING",
        reason: "Chiusura PAPER richiesta; attendo un tick Axi recente e verificato. Andrea9 è sospeso.",
        leaseOwner: null,
        leaseUntil: null,
      }).where(eq(portfolios.id, row.id));
    });
    return;
  }
  if (input.action === "pause") {
    await db.update(portfolios).set({ enabled: false, phase: oldRows[0] && (oldRows[0].state as Book).position ? "PAUSING" : "PAUSED",
      reason: "Nessun nuovo ingresso; la posizione già aperta continua a essere gestita.", leaseOwner: null, leaseUntil: null })
      .where(and(eq(portfolios.userId, user), eq(portfolios.strategyId, ANDREA9_ID)));
    return;
  }
  if (!await deps.entitled(user, "BERTO_GOLDEN_SETUP")) throw new Error("Permesso BERTO richiesto.");
  const { device, main } = await deps.source(user);
  if (!main || (main.state as { currency?: string }).currency !== "EUR") throw new Error("Conto Axi DEMO EUR di BERTO non verificato.");
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user}), 1095648585)`);
    const [old] = await tx.select().from(portfolios).where(and(eq(portfolios.userId, user), eq(portfolios.strategyId, ANDREA9_ID))).for("update");
    if (old && onlyIfMissing) return;
    if (input.action === "start" && old &&
      typeof (old.state as Book & { manualCloseRequestedAt?: unknown }).manualCloseRequestedAt === "string") {
      throw new Error("Attendi la conferma della chiusura prima di riavviare Andrea9.");
    }
    if (old && (old.accountId !== main.accountId || old.deviceId !== device.deviceId || old.currency !== "EUR" || old.initialCapital !== 5000)) {
      throw new Error("Sorgente Andrea9 cambiata: nessuna migrazione o reintegro automatico.");
    }
    const book = old ? structuredClone(old.state as Book) : initialAndrea9(new Date().toISOString());
    if (input.action === "configure") {
      if (old?.enabled || book.position) throw new Error("Metti in pausa Andrea9 e attendi la chiusura della posizione prima di configurarlo.");
      book.params = Andrea9Parameters.parse({ ...book.params, ...input.params });
      // Counterfactuals generated under another base rule set cannot validate this one.
      book.learning = initialLearning();
    } else if (!old?.enabled) book.activeFrom = new Date().toISOString();
    const enabled = input.action === "start";
    const values = { enabled, state: book, phase: enabled ? "WAIT_DATA" : "PAUSED",
      reason: enabled ? "Andrea9 attende H1/H4 nativi e calcoli di rischio MT5; solo simulazione interna." : "Parametri salvati; nessun riavvio automatico.",
      leaseOwner: null, leaseUntil: null };
    if (old) await tx.update(portfolios).set(values).where(eq(portfolios.id, old.id));
    else await tx.insert(portfolios).values({ id: identity(user), userId: user, strategyId: ANDREA9_ID,
      deviceId: device.deviceId, accountId: main.accountId, currency: "EUR", initialCapital: 5000, ...values });
  });
}

export async function getAndrea9(user: string) {
  const [rows, records, learning] = await Promise.all([
    db.select().from(portfolios).where(and(eq(portfolios.userId, user), eq(portfolios.strategyId, ANDREA9_ID))),
    db.select().from(journal).where(eq(journal.userId, user)).orderBy(desc(journal.observedAt)).limit(100),
    loadBertoLearningContext(user, "US500", new Date().toISOString()),
  ]);
  const row = rows[0];
  const feedRows = row ? await db.select().from(marketFeeds).where(and(
    eq(marketFeeds.userId, user), eq(marketFeeds.deviceId, row.deviceId), eq(marketFeeds.accountId, row.accountId),
    sql`${marketFeeds.path} LIKE 'simulation/statistical-data%'`,
  )).orderBy(desc(marketFeeds.receivedAt)).limit(20) : [];
  const recentFeedSnapshots = (["US500", "NASDAQ"] as const).map((symbol) => {
    const requiredBrokerSymbol = symbol === "US500" ? "US500" : "USTECH";
    const candidate = feedRows.find((feed) => {
      const query = new URLSearchParams(feed.path.split("?")[1] ?? "");
      return query.get("symbol") === symbol;
    });
    const query = new URLSearchParams(candidate?.path.split("?")[1] ?? "");
    const verifiedBrokerSymbol = query.get("brokerSymbol");
    const base = {
      strategySymbol: symbol, requiredBrokerSymbol,
      verifiedBrokerSymbol: verifiedBrokerSymbol ?? null,
      status: "UNAVAILABLE" as "VERIFIED" | "UNAVAILABLE" | "CONTRACT_MISMATCH" | "INVALID",
      observedAt: candidate?.receivedAt?.toISOString() ?? null,
      h1Candles: null as number | null, h1Start: null as string | null, h1End: null as string | null,
      h4Candles: null as number | null, h4Start: null as string | null, h4End: null as string | null,
    };
    if (!candidate || !verifiedBrokerSymbol) return base;
    if (verifiedBrokerSymbol !== requiredBrokerSymbol) return { ...base, status: "CONTRACT_MISMATCH" as const };
    try {
      const hydrated = hydrateMarketFeed(candidate);
      const rawPayload = hydrated.payload;
      if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
        throw new Error("Snapshot payload unavailable");
      }
      const payload = rawPayload as Record<string, unknown>;
      const observedAt = typeof payload.observedAt === "string" ? Date.parse(payload.observedAt) : NaN;
      if (!Number.isFinite(observedAt)) throw new Error("Snapshot time unavailable");
      const market = validateAndrea9Snapshot(payload, {
        accountId: row!.accountId, brokerSymbol: requiredBrokerSymbol,
      }, observedAt);
      const first = (bars: Bar[]) => bars[0]?.timestamp ?? null;
      const last = (bars: Bar[]) => bars.at(-1)?.timestamp ?? null;
      return {
        ...base, status: "VERIFIED" as const, observedAt: payload.observedAt as string,
        h1Candles: market.h1.length, h1Start: first(market.h1), h1End: last(market.h1),
        h4Candles: market.h4.length, h4Start: first(market.h4), h4End: last(market.h4),
      };
    } catch {
      return { ...base, status: "INVALID" as const };
    }
  });
  const researchHistory = classifyAndrea9ResearchHistory(recentFeedSnapshots);
  const book = row?.state as Book | undefined;
  // Aggregate all closed trades, not just the visible last 100 journal entries.
  const [stats] = await db.select({
    count: sql<number>`count(*)::int`, wins: sql<number>`count(*) FILTER (WHERE (detail->>'netProfit')::numeric > 0)::int`,
    gains: sql<string>`COALESCE(sum(GREATEST((detail->>'netProfit')::numeric,0)),0)`,
    losses: sql<string>`COALESCE(sum(LEAST((detail->>'netProfit')::numeric,0)),0)`,
    profit: sql<string>`COALESCE(sum((detail->>'netProfit')::numeric),0)`,
  }).from(journal).where(and(eq(journal.userId, user), eq(journal.type, "CLOSE")));
  return { strategyId: ANDREA9_ID, label: "Andrea9", executionMode: "INTERNAL_SIMULATION" as const, liveEnabled: false as const,
    enabled: row?.enabled ?? false, phase: row?.phase ?? "NOT_STARTED", reason: row?.reason ?? null,
    initialCapital: 5000, currency: "EUR", balance: book?.cash ?? null, equity: book?.equity ?? null,
    netProfit: book ? round(book.cash - 5000) : null, openPnl: book?.position?.openPnl ?? null,
    maxDrawdownPct: book?.maxDrawdown ?? null, lastCycleAt: row?.lastCycleAt?.toISOString() ?? null,
    lastMarkedAt: book?.lastMarkedAt ?? null, dataHealth: readBotDataHealth(book),
    position: book?.position ?? null, params: book?.params ?? DEFAULT_ANDREA9,
    diagnostics: {
      ...(book?.diagnostics ?? {}),
      positionForecast: book?.positionForecast ?? null,
      adaptiveLearning: {
        lastCheckedAt: book?.learning?.lastCheckedAt ?? null,
        excluded: book?.learning?.excluded ?? 0,
        truncated: book?.learning?.truncated ?? false,
        sources: book?.learning?.sources ?? [],
        changes: book?.learning?.changes.slice(-10) ?? [],
        minimumSample: PAPER_ADOPTION_THRESHOLD.minTrain + PAPER_ADOPTION_THRESHOLD.minTest,
        minimumTraining: PAPER_ADOPTION_THRESHOLD.minTrain,
        minimumTest: PAPER_ADOPTION_THRESHOLD.minTest,
        minimumDays: PAPER_ADOPTION_THRESHOLD.minUtcDates,
        batchSize: PAPER_ADOPTION_BATCH_SIZE,
        symbols: Object.fromEntries(["US500", "NASDAQ"].map(symbol => {
          const s = book?.learning?.symbols[symbol];
          return [symbol, {
            phase: s?.phase ?? "COLLECTING", profile: s?.profile ?? "baseline",
            entryBlocked: s?.entryBlocked ?? false,
            riskMultiplier: s?.riskMultiplier ?? 1,
            lastBatchReviewAt: s?.lastBatchReviewAt ?? null,
            reviewBatchCount: s?.reviewBatchCount ?? 0,
            alternativesClosed: s?.outcomes.length ?? 0, alternativesOpen: s?.shadows.length ?? 0,
            excludedAlternatives: s?.excluded ?? 0, profiles: s?.report ?? [], rules: s?.bertoReport ?? [],
            combination: book?.learning?.combinations[symbol] ?? [],
            exploration: s?.exploration ? {
              selectedAt: s.exploration.selectedAt, scores: s.exploration.scores,
              sourceObservations: s.exploration.sourceObservations, sourceMeanR: s.exploration.sourceMeanR,
            } : null,
          }];
        })),
        baseParams: book?.params ?? DEFAULT_ANDREA9,
        effectiveParams: Object.fromEntries(["US500", "NASDAQ"].map(symbol => [symbol,
          profileParams(book?.params ?? DEFAULT_ANDREA9, book?.learning?.symbols[symbol]?.profile ?? "baseline",
            book?.learning?.symbols[symbol]?.riskMultiplier ?? 1)])),
      },
      berto10OutcomeEvidence: {
        closedTrades: learning.strategyOutcomes.BERTO_VARIANT_10?.closedTrades ?? 0,
        wins: learning.strategyOutcomes.BERTO_VARIANT_10?.wins ?? 0,
        winRatePct: learning.strategyOutcomes.BERTO_VARIANT_10?.winRatePct ?? null,
        realizedPnl: learning.strategyOutcomes.BERTO_VARIANT_10?.netProfit ?? null,
        lastClosedAt: learning.strategyOutcomes.BERTO_VARIANT_10?.lastClosedAt ?? null,
        lookbackDays: learning.windowDays,
        asOf: learning.asOf,
        use: "SEPARATE_PNL_WITH_VALIDATED_ADAPTIVE_LEARNING",
      },
    },
    brokerSymbols: book?.brokerSymbols ?? {},
    closedTrades: stats?.count ?? 0, winRate: stats?.count ? stats.wins / stats.count * 100 : null,
    profitFactor: stats && Number(stats.losses) < 0 ? Number(stats.gains) / -Number(stats.losses) : null,
    expectancy: stats?.count ? Number(stats.profit) / stats.count : null,
    validation: "NOT_OUT_OF_SAMPLE_VALIDATED",
    warnings: ["PAPER_NOT_BROKER_FILLS", "PARAMETERS_NOT_OPTIMIZED", "FIVE_YEAR_HISTORY_NOT_VERIFIED",
      "COSTS_CONSERVATIVE_ESTIMATES", "GAP_RISK_CAN_EXCEED_STOP", "NO_AUTOMATIC_LIVE"],
    research: {
      status: researchHistory.status,
      reason: researchHistory.reason,
      source: "MT5_NATIVE_RATES_BRIDGE",
      minimumHistoryYears: 5,
      actualPeriodStart: null,
      actualPeriodEnd: null,
      nativeTimeframes: ["H1", "H4"],
      verifiedCandles: null,
      contracts: [
        { strategySymbol: "US500", requiredBrokerSymbol: "US500",
          verifiedBrokerSymbol: recentFeedSnapshots.find((snapshot) => snapshot.strategySymbol === "US500" && snapshot.status === "VERIFIED")?.verifiedBrokerSymbol ?? null },
        { strategySymbol: "NASDAQ", requiredBrokerSymbol: "USTECH",
          verifiedBrokerSymbol: recentFeedSnapshots.find((snapshot) => snapshot.strategySymbol === "NASDAQ" && snapshot.status === "VERIFIED")?.verifiedBrokerSymbol ?? null },
      ],
      recentFeedSnapshots,
      walkForward: {
        status: researchHistory.status,
        trainingMonths: 24,
        testMonths: 6,
        purgeHoldingBars: 48,
        parameterSelection: "Solo training cronologico; nessuna selezione sui periodi test.",
        baseline: "Direzione casuale sulle stesse opportunità e sugli stessi costi; confronto non eseguito.",
      },
      costs: {
        status: "CONFIGURED_ESTIMATES_ONLY" as const,
        commissionPerLotPerSide: DEFAULT_ANDREA9.commissionPerLot,
        slippageAtrPerSide: DEFAULT_ANDREA9.slippageAtr,
        swapReserveDays: 30,
        negativeSwapUnitsPerDay: 3,
      },
      metrics: null,
      limitations: [
        "DATA_QUALITY_UNVERIFIED",
        "METRICS_NOT_RUN",
        "ESTIMATED_COSTS",
        "PAPER_NOT_EVIDENCE",
        "CYCLE_HISTORY_LIMITED",
        "ARCHIVE_NOT_QUERIED",
      ],
    },
    events: records.map(r => ({ id: r.id, at: r.observedAt.toISOString(), type: r.type, symbol: r.symbol, detail: r.detail as Record<string, unknown> })),
  };
}

/** Cross-strategy checks affect Andrea9 only. No existing BERTO rule or authorization is changed. */
export function exposureVeto(input: { market: Market; symbol: string; other?: Market; book: Book; paperRisk: number; paperSymbols: string[]; risk: number }) {
  const { market: m, book: b } = input, p = b.params, basis = Math.min(b.equity, m.accountEquity);
  if (!m.nativeProtected) return "REJECT_PROTECTION: esposizione Axi senza stop o rischio non verificabile.";
  if (m.accountEquity <= (b.dayBrokerEquity ?? m.accountEquity) * (1 - p.maxDailyLossPercent / 100) ||
    b.equity <= (b.dayPaperEquity ?? b.equity) * (1 - p.maxDailyLossPercent / 100) ||
    Math.max(0, m.accountBalance - m.accountEquity) >= basis * p.maxDailyLossPercent / 100) return "REJECT_DAILY_LOSS: perdita aggregata Axi oltre il limite.";
  if (m.nativeRisk + input.paperRisk + input.risk > basis * p.maxAggregateRiskPercent / 100) return "REJECT_AGGREGATE_RISK: budget complessivo esposizioni superato.";
  const exposures = [...m.exposureSymbols, ...input.paperSymbols];
  if (exposures.includes(m.brokerSymbol) || exposures.includes(input.symbol)) return "REJECT_OVERLAP: stesso strumento già impegnato da un’altra strategia.";
  if (exposures.length) {
    if (!input.other || exposures.some(s => s !== input.other!.brokerSymbol && !["US500", "NASDAQ"].includes(s))) {
      return "REJECT_CORRELATION_UNKNOWN: correlazione con le esposizioni esistenti non verificata.";
    }
    const value = correlation(m.h1, input.other.h1);
    if (value === null || Math.abs(value) >= p.correlationLimit) return "REJECT_CORRELATION: esposizioni correlate o campione insufficiente.";
  }
  return null;
}

export async function runAndrea9Cycle(row: Portfolio, lease: string, deps = {
  source, inventory: sharedFeed.inventory, read: (deviceId: string, path: string) => sharedMarketFeed.read(deviceId, path, "ANDREA9"),
  entitled: hasStrategyEntitlement, now: () => new Date(),
}) {
  const closeRequested = typeof (row.state as Book & { manualCloseRequestedAt?: unknown }).manualCloseRequestedAt === "string";
  const book = structuredClone(row.state as Book & { manualCloseRequestedAt?: string }), events: Event[] = [];
  const { device, main } = await deps.source(row.userId);
  if (!main || main.accountId !== row.accountId || device.deviceId !== row.deviceId ||
    !device.lastSeenAt || deps.now().getTime() - device.lastSeenAt.getTime() > 30000 ||
    device.lastSeenAt.getTime() > deps.now().getTime() + 1000) throw new Error("WAIT_CONNECTION: sorgente Axi di Andrea9 non online o cambiata.");
  if (!await deps.entitled(row.userId, "BERTO_GOLDEN_SETUP") && !closeRequested) throw new Error("Permesso BERTO richiesto.");
  if (!closeRequested && row.enabled && !book.position &&
    ["US500", "NASDAQ"].every(symbol => shouldDeferAxiEntryReads(symbol, false, deps.now()))) {
    const reason = ["US500", "NASDAQ"].map(symbol => axiClosedSessionReason(symbol)).join(" ");
    for (const symbol of ["US500", "NASDAQ"]) book.diagnostics[symbol] = { reason };
    await db.update(portfolios).set({ state: book, phase: "WAIT_SESSION", reason, leaseOwner: null, leaseUntil: null })
      .where(and(eq(portfolios.id, row.id), eq(portfolios.leaseOwner, lease),
        sql`${portfolios.leaseUntil} > now()`));
    return;
  }
  const inventory = await deps.inventory(row.deviceId, row.accountId);
  const peerRows = await db.select().from(portfolios).where(and(eq(portfolios.userId, row.userId),
    eq(portfolios.deviceId, row.deviceId), eq(portfolios.accountId, row.accountId)));
  book.learning ??= initialLearning();
  // Position management never waits for a learning query; new knowledge affects future entries only.
  if (!book.position && !closeRequested && row.enabled) {
    const evidence = await loadAndrea9Evidence(row, deps.now().toISOString());
    const before = JSON.stringify(book.learning.changes.at(-1));
    updateSourceLearning(book.learning, evidence, deps.now().toISOString(), book.activeFrom);
    if (JSON.stringify(book.learning.changes.at(-1)) !== before) {
      events.push(event(deps.now().toISOString(), "LEARNING_CHANGE", "ALL", {
        changes: book.learning.changes.slice(-2), scope: "NEXT_PAPER_ENTRIES_ONLY",
      }));
    }
  }
  const markets = new Map<string, Market>();
  const dataFailures: string[] = [];
  const budget = Math.min(book.cash, book.equity) * book.params.riskPercent / 100;
  if (budget <= 0) throw new Error("WAIT_CAPITAL: equity virtuale non sufficiente; nessun reintegro.");
  for (const symbol of ["US500", "NASDAQ"]) {
    if (!row.enabled && book.position?.symbol !== symbol) continue;
    if (book.position && book.position.symbol !== symbol) continue;
    if (shouldDeferAxiEntryReads(symbol, Boolean(book.position), deps.now())) {
      book.diagnostics[symbol] = { reason: axiClosedSessionReason(symbol) };
      continue;
    }
    try {
      const peer = peerRows.find(r => r.strategyId === (symbol === "US500" ? "BERTO_VARIANT_2" : "BERTO_NASDAQ_ASIA"));
      const nativeSymbol = (main.state as { brokerSymbol?: string }).brokerSymbol;
      const preferred = book.brokerSymbols[symbol] ?? peer?.brokerSymbol ?? (symbol === "US500" ? nativeSymbol : undefined);
      const mapping = resolveSharedSymbol(inventory, symbol, preferred);
      const effective = profileParams(book.params, book.learning.symbols[symbol]?.profile ?? "baseline",
        book.learning.symbols[symbol]?.riskMultiplier ?? 1);
      const params = new URLSearchParams({ symbol, brokerSymbol: mapping.brokerSymbol, riskBudget: String(
        Math.min(book.cash, book.equity) * effective.riskPercent / 100),
        atrPeriod: String(book.params.atrPeriod), stopAtr: String(book.params.stopAtr),
        slippageAtr: String(book.params.slippageAtr), commissionPerLot: String(book.params.commissionPerLot) });
      const raw = await deps.read(row.deviceId, `simulation/statistical-data?${params}`);
      const market = validateAndrea9Snapshot(raw, { accountId: row.accountId, brokerSymbol: mapping.brokerSymbol }, deps.now().getTime());
      markets.set(symbol, market); book.brokerSymbols[symbol] = mapping.brokerSymbol;
      book.diagnostics[symbol] = { reason: "VERIFIED_NATIVE_H1_H4" };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Dati non disponibili.";
      dataFailures.push(`${symbol}: ${message}`);
      book.diagnostics[symbol] = { reason: /HTTP (400|403|404)/.test(message)
        ? "WAIT_CAPABILITY: il bridge risponde ma non espone ancora il feed H1/H4 e i controlli MT5 richiesti da Andrea9. Nessuna operazione simulata." : message };
    }
  }
  const now = deps.now().toISOString();
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(deps.now());
  const firstMarket = markets.values().next().value as Market | undefined;
  if (firstMarket && book.day !== day) {
    book.day = day; book.dayBrokerEquity = firstMarket.accountEquity; book.dayPaperEquity = book.equity;
  }
  if (book.position) {
    const m = markets.get(book.position.symbol);
    if (m) {
      if (!closeRequested) {
        const priorAt = Date.parse(book.positionForecast?.generatedAt ?? "");
        const latestH1Close = m.h1.at(-1) ? Date.parse(m.h1.at(-1)!.timestamp) + 3_600_000 : NaN;
        const priorAge = deps.now().getTime() - priorAt;
        const reusable = Number.isFinite(priorAt) && Number.isFinite(latestH1Close) &&
          priorAge >= 0 && priorAge < 60_000 && priorAt >= latestH1Close;
        if (!reusable) {
          const state = book.learning.symbols[book.position.symbol];
          const forecastParams = profileParams(book.params, state?.profile ?? book.position.learningProfile ?? "baseline",
            state?.riskMultiplier ?? 1);
          book.positionForecast = simulateAndrea9Position({ position: book.position, h1: m.h1, h4: m.h4,
            params: forecastParams, now: m.observedAt, bid: m.bid, ask: m.ask, pointValue: m.pointValue });
        }
      }
      events.push(...manageAndrea9(book, { ...m, now, symbol: book.position.symbol, value: m.pointValue,
        forceClose: closeRequested, quoteAt: m.quoteAt }));
      if (!book.position) book.positionForecast = null;
    }
  } else {
    book.positionForecast = null;
  }
  // An actual internal PAPER closure supersedes its hypothetical path.
  // Do not count both as independent evidence for the same profile and signal.
  for (const closed of events.filter(e => e.type === "CLOSE")) {
    const p = closed.detail;
    const state = book.learning.symbols[closed.symbol];
    if (!state || typeof p.netProfit !== "number" || typeof p.riskAmount !== "number" || p.riskAmount <= 0 ||
      typeof p.openedAt !== "string" || typeof p.signalAt !== "string") continue;
    const rule = typeof p.learningProfile === "string" ? p.learningProfile : "baseline";
    const movement = p.movement && typeof p.movement === "object" && !Array.isArray(p.movement)
      ? p.movement as { samples?: number; maxFavorableR?: number; maxAdverseR?: number; maxGivebackR?: number } : null;
    const id = digest([rule, closed.symbol, p.signalAt]);
    state.outcomes = state.outcomes.filter(o => o.id !== id);
    state.shadows = state.shadows.filter(s => s.id !== id);
    state.seen[id] = p.openedAt;
    state.outcomes.push({ id, rule, symbol: closed.symbol, side: p.side as "buy" | "sell",
      openedAt: p.openedAt, closedAt: closed.at, r: p.netProfit / p.riskAmount, kind: "RECORDED_PAPER",
      movement: movement ? {
        samples: movement.samples ?? 0, maxFavorableR: movement.maxFavorableR ?? 0,
        maxAdverseR: movement.maxAdverseR ?? 0, maxGivebackR: movement.maxGivebackR ?? 0,
      } : undefined });
  }
  if (row.enabled && !closeRequested) for (const [symbol, market] of markets) {
    observeAlternatives(book.learning, symbol, book.params, market, now);
  }
  // One position for the whole strategy, not one independently for each instrument.
  if (row.enabled && !book.position) for (const [symbol, m] of markets) {
    const { assessment, params: effective } = learnedAssessment(book.learning, symbol, book.params, m.h1, m.h4, deps.now().getTime());
    book.diagnostics[symbol] = assessment;
    const at = assessment.signalAt;
    if (!at || Date.parse(at) < Date.parse(book.activeFrom) || book.consumed[symbol] === at) continue;
    // Retry only when quote freshness expires while the second instrument was read.
    if (deps.now().getTime() - Date.parse(m.quoteAt) > AXI_MAX_QUOTE_AGE_MS) {
      dataFailures.push(`${symbol}: WAIT_QUOTE: lettura precedente scaduta.`);
      book.diagnostics[symbol] = { ...assessment, reason: "WAIT_QUOTE: lettura precedente scaduta." }; continue;
    }
    book.consumed[symbol] = at;
    const c = assessment.candidate;
    let reason = assessment.reason;
    if (c) {
      const check = m.riskChecks[c.side], direction = c.side === "buy" ? 1 : -1;
      const otherPositions = peerRows.filter(r => r.strategyId !== ANDREA9_ID).flatMap(r => {
        const state = r.state as { positions?: { riskAmount?: number }[]; position?: { riskAmount?: number } | null };
        return (state.positions ?? (state.position ? [state.position] : [])).map(p => ({ ...p, symbol: r.brokerSymbol ?? "" }));
      });
      const risk = check.riskAmount;
      const actualAtr = Math.abs(c.atr - m.atr);
      const slip = book.params.slippageAtr * c.atr, entry = (c.side === "buy" ? m.ask : m.bid) + direction * slip;
      const stop = check.stop ?? 0;
      const reward = (c.ema - entry) * direction, lossDistance = (entry - stop) * direction;
      reason = !check.ready ? `REJECT_MT5_RISK: ${check.reason ?? "calcolo MT5 indisponibile"}`
        : actualAtr > Math.max(1e-8, c.atr * 1e-8) ? "REJECT_ATR: ATR del calcolo MT5 diverso dal segnale."
        : m.ask - m.bid > book.params.maxSpreadAtr * c.atr ? "REJECT_SPREAD: spread eccessivo rispetto all’ATR."
        : !risk || !check.volume || !check.margin || !check.swapPerLotPerDay && check.swapPerLotPerDay !== 0 ||
          risk > Math.min(m.riskBudget, Math.min(book.equity, m.accountEquity) * effective.riskPercent / 100) + 1e-8
          ? "REJECT_BUDGET: dimensionamento e costi non verificati entro il rischio massimo."
        : !check.entry || Math.abs(check.entry - entry) > 1e-8 ||
          Math.abs(stop - (entry - direction * book.params.stopAtr * c.atr)) > Math.max(1e-8, c.atr * 1e-8) ||
          check.volume < m.minimumLot || check.volume > m.maximumLot ||
          Math.abs(check.volume / m.lotStep - Math.round(check.volume / m.lotStep)) > 1e-6 ||
          check.margin > m.freeMargin ? "REJECT_CONTRACT: lotto, margine o prezzo non coerenti con MT5."
        : lossDistance <= 0 || reward <= 0 ||
          (reward * check.volume * m.pointValue - 2 * book.params.commissionPerLot * check.volume -
            2 * slip * check.volume * m.pointValue - 30 * check.swapPerLotPerDay! * check.volume) / risk < book.params.minRewardRisk
          ? "REJECT_REWARD_RISK: ritorno all’EMA50 insufficiente dopo i costi conservativi."
        : otherPositions.some(p => !Number.isFinite(p.riskAmount) || p.riskAmount! < 0 || !p.symbol)
          ? "REJECT_PAPER_RISK_UNKNOWN: esposizione delle altre simulazioni non verificata."
        : exposureVeto({ market: m, symbol, other: markets.get(symbol === "US500" ? "NASDAQ" : "US500"), book,
          paperRisk: otherPositions.reduce((sum, p) => sum + p.riskAmount!, 0), paperSymbols: otherPositions.map(p => p.symbol), risk }) ?? "OPEN";
      if (reason === "OPEN") {
        book.position = { id: digest([row.userId, ANDREA9_ID, symbol, at]), symbol, brokerSymbol: m.brokerSymbol,
          side: c.side, openedAt: now, signalAt: at, entry: round(entry), stop, takeProfit: c.ema,
          volume: check.volume!, riskAmount: risk!, value: m.pointValue, spread: m.ask - m.bid,
          slippage: slip, commission: book.params.commissionPerLot, swapPerDay: check.swapPerLotPerDay!,
          learningProfile: book.learning.symbols[symbol]?.profile ?? "baseline",
          entryEvidence: { z: c.z, previousZ: c.previousZ, slope: assessment.slope ?? 0,
            volatility: assessment.volatility ?? 0, atr: c.atr, ema: c.ema,
            zThreshold: effective.zThreshold, maxH4SlopeAtr: effective.maxH4SlopeAtr,
            maxVolatilityRatio: effective.maxVolatilityRatio, minRewardRisk: effective.minRewardRisk },
          heldBars: 0, openPnl: round(-((m.ask - m.bid) + slip) * check.volume! * m.pointValue -
            check.volume! * book.params.commissionPerLot * 2) };
        events.push(event(now, "OPEN", symbol, { ...book.position, indicators: c, riskProof: check, params: effective,
          learningProfile: book.learning.symbols[symbol]?.profile ?? "baseline",
          sourceCombination: book.learning.combinations[symbol] ?? [] }));
      }
    }
    book.diagnostics[symbol] = { ...assessment, reason };
    events.push(event(at, c ? reason === "OPEN" ? "SIGNAL_ACCEPTED" : "REJECT" : "WAIT", symbol,
      { reason, assessment, params: effective, quoteAt: m.quoteAt,
        learningProfile: book.learning.symbols[symbol]?.profile ?? "baseline" }));
    if (book.position) break;
  }
  if (!book.position || markets.has(book.position.symbol)) markAndrea9(book, now);
  const manuallyClosed = events.some(e => e.type === "CLOSE" && e.detail.reason === "MANUAL_CLOSE");
  const reason = manuallyClosed ? "Posizione PAPER chiusa su quotazione Axi verificata; Andrea9 è sospeso."
    : Object.entries(book.diagnostics).map(([s, a]) => `${s}: ${a.reason}`).join(" | ");
  const checkedSymbols = book.position ? [book.position.symbol] : ["US500", "NASDAQ"];
  const allCheckedMarketsClosed = checkedSymbols.every(symbol =>
    typeof book.diagnostics[symbol]?.reason === "string" && book.diagnostics[symbol]!.reason!.startsWith("WAIT_SESSION"));
  await db.transaction(async tx => {
    const checkedQuotes = [...markets.values()].map(m => m.quoteAt).sort();
    const health = checkedQuotes.length
      ? verifiedBotData(row.state, checkedQuotes[0]!, book.position ? "POSITION_OPEN" : "MONITORING")
      : readBotDataHealth(row.state);
    const state = { ...book, dataHealth: dataFailures.length
      ? failedBotData({ dataHealth: { ...health, operationalPhase: readBotDataHealth(row.state).operationalPhase,
          issueSince: readBotDataHealth(row.state).issueSince } }, dataFailures.join(" · "))
      : health };
    const [updated] = await tx.update(portfolios).set({ state, lastCycleAt: new Date(), phase:
      book.position ? row.enabled ? "POSITION_OPEN" : "PAUSING" : !row.enabled ? "PAUSED" :
        markets.size ? "MONITORING" : reason.includes("WAIT_CAPABILITY") ? "WAIT_CAPABILITY" :
          allCheckedMarketsClosed ? "WAIT_SESSION" : "WAIT_DATA",
      reason, leaseOwner: null, leaseUntil: null }).where(and(eq(portfolios.id, row.id), eq(portfolios.leaseOwner, lease),
      sql`${portfolios.leaseUntil} > now()`)).returning({ id: portfolios.id });
    if (!updated) return;
    for (const e of events) await tx.insert(journal).values({ id: e.id, userId: row.userId,
      observedAt: new Date(e.at), type: e.type, symbol: e.symbol, detail: e.detail }).onConflictDoNothing();
  });
}

export function startAndrea9Scheduler() {
  let nextEnrollment = 0;
  const unsupportedUntil = new Map<string, number>();
  const tick = async () => {
    try {
      if (Date.now() >= nextEnrollment) {
        nextEnrollment = Date.now() + 60000;
        const active = await db.select({ userId: portfolios.userId }).from(portfolios)
          .where(and(eq(portfolios.enabled, true), sql`${portfolios.strategyId} <> ${ANDREA9_ID}`)).limit(100);
        for (const user of new Set(active.map(r => r.userId))) try {
          await controlAndrea9(user, { action: "start" }, true);
        } catch (error) { logger.warn({ err: error }, "Andrea9 awaits the existing owner-approved DEMO source"); }
      }
      const rows = await db.select().from(portfolios).where(and(eq(portfolios.strategyId, ANDREA9_ID),
        or(eq(portfolios.enabled, true), sql`${portfolios.state}->'position'->>'side' IS NOT NULL`))).limit(100);
      for (const candidate of rows) {
        // Samples are persisted across API replicas; an in-process event clock
        // cannot prove that this cycle consumed the latest broadcast. The
        // periodic pass reads the common store only, never dispatches to MT5.
        if ((unsupportedUntil.get(candidate.deviceId) ?? 0) > Date.now()) continue;
        const lease = randomUUID();
        const [row] = await db.update(portfolios).set({ leaseOwner: lease, leaseUntil: new Date(Date.now() + 60000) })
          .where(and(eq(portfolios.id, candidate.id), or(isNull(portfolios.leaseUntil), lt(portfolios.leaseUntil, new Date())))).returning();
        if (!row) continue;
        try {
          await runAndrea9Cycle(row, lease);
          const [state] = await db.select({ phase: portfolios.phase }).from(portfolios).where(eq(portfolios.id, row.id));
          if (state?.phase === "WAIT_CAPABILITY") unsupportedUntil.set(row.deviceId, Date.now() + 300000);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Dati Andrea9 indisponibili.";
          const closePending = typeof (row.state as Book & { manualCloseRequestedAt?: unknown }).manualCloseRequestedAt === "string";
          await db.update(portfolios).set({ phase: closePending ? "CLOSING"
            : reason.startsWith("WAIT_RECONCILIATION") ? "WAIT_RECONCILIATION" : "WAIT_DATA",
            state: sql`${portfolios.state} || ${JSON.stringify({ dataHealth: failedBotData(row.state, reason) })}::jsonb`,
            reason: closePending ? `Chiusura in attesa: ${reason}` : reason, lastCycleAt: new Date(), leaseOwner: null,
            leaseUntil: paperConsumerRetryAt(reason, Date.now()) })
            .where(and(eq(portfolios.id, row.id), eq(portfolios.leaseOwner, lease)));
        }
      }
    } catch (error) { logger.error({ err: error }, "Andrea9 PAPER worker unavailable; no broker execution path"); }
  };
  const wake = createSampleDrivenRunner(tick,
    err => logger.error({ err }, "Andrea9 sample wake failed"));
  sharedMarketFeed.onSample(() => { void wake(); });
  const timer = setInterval(() => { void wake(); }, 3000); timer.unref(); void wake();
}
