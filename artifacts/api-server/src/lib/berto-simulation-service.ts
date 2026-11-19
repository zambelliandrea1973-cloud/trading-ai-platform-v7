import { createHash, randomUUID } from "node:crypto";
import { failedBotData, readBotDataHealth, verifiedBotData } from "./bot-data-health";
import { and, eq, isNull, lt, lte, or, sql, desc } from "drizzle-orm";
import { db, bertoSimulationsTable as portfolios, bertoSimulationTradesTable as trades,
  bertoDemoRunsTable as nativeRuns } from "@workspace/db";
import type { BertoSimulationComparison, BertoSimulationPortfolio, BertoSimulationTrade } from "@workspace/api-zod";
import { BERTO_DAX_DEMO_ID, BERTO_MAIN_ID, BERTO_MAIN_PAPER_ID, GUIDE_METHODS, bertoProfile, isGuideMethod } from "./berto-profiles";
import { PAPER_IDS, paperId, initialPaperBook, advancePaper, paperStatistics,
  type PaperBook, type PaperId, type PaperMarket, type PaperPosition } from "./berto-paper-engine";
import { clock, localUtc, assertGuideBars, type GuideBar } from "./guide-strategies";
import { getBertoDemoReport } from "./berto-demo-report";
import { getBertoMt4Report } from "./berto-mt4-service";
import { bertoVariantMetrics } from "./berto-variant-metrics";
import { createDeviceAdapter, resolveOwnerExecutionDevice } from "./broker/execution-device";
import { bertoPositionMetrics, createBertoAccountReader, projectBertoPositionsRead } from "./berto-native-account";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { sharedMarketFeed, startSharedMarketFeed } from "./shared-market-feed-service";
import { createSampleDrivenRunner, paperConsumerRetryAt } from "./sample-driven-runner";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { getPaperReadDeferral } from "./paper-entry-schedule";
import { AXI_MAX_QUOTE_AGE_MS } from "./broker/quote-policy";
import { createConfiguredGuideQqqSource } from "./qqqPreviousDailySource";
import { resolveNyseSessions } from "./nyseCalendar";
import { getBertoMarketSessions } from "./berto-market-hours";
import { getBotCapitalUsage } from "./bot-capital-usage";
import { hasStrategyEntitlement } from "./strategyEntitlements";
import { logger } from "./logger";
import { assertSimulationFrames, createSharedBertoFeed } from "./berto-shared-feed";
import { configureSharedFiveBrains, getSharedFiveBrains, runSharedFiveBrains } from "./fiveBrains-shared-simulation";
import { FIVE_BRAINS_MANUAL_PAUSE_PREFIX } from "./fiveBrainsEnrollment";
import { FIVE_BRAINS_PAPER_ID } from "./fiveBrains-paper-engine";
import { selectFiveBrainsMarket, fiveBrainsMarket } from "./fiveBrains-markets";
import { DEFAULT_BERTO_SETTINGS, type BertoSettings } from "./bertoGoldenSetup";
import { getBertoSettings } from "./bertoSettingsStore";
const readNativeAccount = createBertoAccountReader(deviceId => createDeviceAdapter(deviceId).getAccountSnapshot());
type DirectNativePositionRead = NonNullable<ReturnType<typeof projectBertoPositionsRead>>;
const directNativePositionReads = new Map<string, {
  retryAt: number; value?: DirectNativePositionRead; pending?: Promise<void>;
}>();

/** Refresh MT5 positions outside the BERTO trading cycle without delaying dashboard responses. */
function readDirectBertoPositions(input: {
  userId: string; deviceId?: string; accountId?: string; currency?: string; online: boolean;
}): DirectNativePositionRead | undefined {
  if (!input.online || !input.deviceId || !input.accountId || !input.currency) return undefined;
  const now = Date.now();
  const key = JSON.stringify([input.userId, input.deviceId, input.accountId]);
  let entry = directNativePositionReads.get(key);
  if (!entry) {
    entry = { retryAt: 0 };
    directNativePositionReads.set(key, entry);
  }
  if (!entry.pending && now >= entry.retryAt) {
    const target = entry;
    target.retryAt = now + 30_000;
    const adapter = createDeviceAdapter(input.deviceId);
    target.pending = (async () => {
      try {
        const account = await adapter.getAccountSnapshot();
        const receivedAt = Date.now();
        if (account.externalAccountId !== input.accountId || account.accountIdentityVerified !== true ||
          account.accountEnvironment !== "DEMO" || account.terminalType !== "MT5" ||
          account.currency !== input.currency || !account.observedAt ||
          receivedAt - Date.parse(account.observedAt) < -1_000 ||
          receivedAt - Date.parse(account.observedAt) > 30_000) {
          throw new Error("The fresh MT5 DEMO account identity was not verified.");
        }
        const positions = await adapter.getPositions();
        const positionsReceivedAt = Date.now();
        // The account identity read must still be fresh after the positions
        // request; do not stamp a slow/stale response as a new snapshot.
        if (positionsReceivedAt - Date.parse(account.observedAt) > 30_000 ||
          positionsReceivedAt - Date.parse(account.observedAt) < -1_000) {
          throw new Error("MT5 account evidence expired while reading positions.");
        }
        const projected = projectBertoPositionsRead({
          accountId: input.accountId!, currency: input.currency!,
          accountObservedAt: account.observedAt,
          observedAt: new Date(positionsReceivedAt).toISOString(), now: positionsReceivedAt, positions,
          commentPrefix: bertoProfile(BERTO_MAIN_ID).commentPrefix,
          strategyId: BERTO_MAIN_ID,
        });
        if (!projected) throw new Error("MT5 positions could not be attributed safely to BERTO 1.");
        target.value = projected;
      } catch (error) {
        target.value = undefined;
        logger.info({ err: error, strategyId: BERTO_MAIN_ID },
          "Direct MT5 position read unavailable; preserving the last verified BERTO evidence");
      } finally {
        target.pending = undefined;
        target.retryAt = Date.now() + 30_000;
      }
    })();
  }
  const value = entry.value;
  return value && value.metrics.observedAt &&
    Date.now() - Date.parse(value.metrics.observedAt) <= 30_000 ? value : undefined;
}

export const sharedFeed = createSharedBertoFeed((deviceId, path) => sharedMarketFeed.read(deviceId, path));
const identity = (user: string, strategy: string) => createHash("sha256").update(JSON.stringify([user, strategy])).digest("hex");
const qqqSource = createConfiguredGuideQqqSource(async url => {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: "error" });
  if (!r.ok) throw new Error("Fonte QQQ non disponibile.");
  return r.json();
});
export const simulationMethod = (id: PaperId, mainSettings?: BertoSettings) => id === BERTO_MAIN_PAPER_ID ? {
  number: 1, label: "BERTO 1", symbol: "US500", riskPercent: mainSettings?.riskPercent ?? DEFAULT_BERTO_SETTINGS.riskPercent,
  riskBasis: "TRADE",
  rules: ["Stessa strategia Breakout QQQ di BERTO 1 DEMO; letture Axi condivise, nessun ordine al broker.",
    `Rischio ${mainSettings?.riskPercent ?? DEFAULT_BERTO_SETTINGS.riskPercent}%; stop ${mainSettings?.stopPoints ?? DEFAULT_BERTO_SETTINGS.stopPoints} punti.`,
    `Trailing ${mainSettings?.trailingDistancePoints ?? DEFAULT_BERTO_SETTINGS.trailingDistancePoints} punti; sessione e limiti derivano dalle impostazioni BERTO 1.`],
} : isGuideMethod(id) ? {
  number: GUIDE_METHODS[id].number, label: `BERTO ${GUIDE_METHODS[id].number}`, symbol: GUIDE_METHODS[id].symbol,
  riskPercent: GUIDE_METHODS[id].risk, riskBasis: id === "BERTO_FADE_QQQ" ? "LEVEL_GROUP" : "TRADE",
  rules: [GUIDE_METHODS[id].stop, GUIDE_METHODS[id].trailing, GUIDE_METHODS[id].exit, ...GUIDE_METHODS[id].rules],
} : id === "BERTO_VARIANT_10" ? {
  number: 10, label: "BERTO 10", symbol: "US500", riskPercent: 1, riskBasis: "LEVEL_GROUP",
  rules: [
    "Respinta stop: livelli US500 basati sui centesimi dell’High/Low QQQ della seduta NYSE precedente.",
    "Due ingressi contro l’arrivo a livello e ±8 punti; stop 20; uscita singola su EMA50 M1 se favorevole di almeno 3 punti, altrimenti 6; target di gruppo 3 punti.",
    "Respinta 08:00–16:00 Europe/Rome; chiusura alle 17:00. Retest solo dopo una M1 chiusa interamente oltre 5 punti dal livello.",
    "Stop giornaliero dopo il primo gruppo negativo o +16 punti realizzati. Cinque sedute a size piena, poi metà size fino a una giornata negativa; inversioni sempre a size piena.",
    "Rottura 15: prima toccata per sessione, ingresso 15 punti nel verso d’arrivo; inseguimento massimo 3, spread massimo 3, EMA50 H1 entro 70 punti, stop 5 e trailing 20.",
    "Rottura 09:00–21:00 Europe/Rome; chiusura Rottura e inversioni alle 22:00. Nessun ingresso nei festivi, nelle mezze sedute o nel giorno feriale successivo.",
    "Rischio iniziale: Respinta 1% sul caso peggiore del gruppo e inversione; Rottura 0,25% per trade. PAPER interno: nessun ordine broker.",
  ],
} : { number: 2, label: "BERTO 2", symbol: "US500", riskPercent: 2, riskBasis: "TRADE",
  rules: ["Breakout QQQ v4.50 con protezione aggiuntiva: stop 13 punti; trailing 25; nessun TP fisso.",
    "Solo nuovi trade: da +1 rischio iniziale netto, stop a protezione del 50% del massimo profitto netto; prevale sul trailing 25 solo se più stretto.",
    "La protezione non arretra; gap, slippage o dati mancanti possono peggiorare il risultato. Posizioni precedenti invariate.",
    "Rischio 2%; range precedente <1.3%; livelli entro 50 punti dall’apertura.",
    "Ingresso livello ±8; spread massimo 2; inseguimento massimo 2 punti; un trade per livello."] };
type Portfolio = typeof portfolios.$inferSelect;
let wakePaperScheduler: (() => void) | undefined;

export async function source(userId: string) {
  const [main] = await db.select().from(nativeRuns).where(and(eq(nativeRuns.userId, userId),
    eq(nativeRuns.strategyId, "BERTO_GOLDEN_SETUP")));
  const binding = main ?? await resolveOwnerExecutionDevice(userId);
  const device = binding ? await mt5OutboundStore.getDevice(binding.deviceId) : null;
  if (!device || device.clerkUserId !== userId || device.status !== "paired") {
    throw new Error("Nessun bridge DEMO di proprietà disponibile. Configura prima il collegamento di BERTO.");
  }
  return { main, device };
}
export async function getSimulationSymbols(userId: string) {
  const { device, main } = await source(userId);
  if (!main) throw new Error("Conto BERTO 1 non verificato.");
  return { symbols: await sharedFeed.inventory(device.deviceId, main.accountId) };
}

export async function getSimulations(userId: string): Promise<BertoSimulationComparison> {
  const [saved, ledger, mainRows, daxRows, native, daxNative, devices] = await Promise.all([
    db.select().from(portfolios).where(eq(portfolios.userId, userId)),
    db.select().from(trades).where(eq(trades.userId, userId)).orderBy(desc(trades.closedAt)),
    db.select().from(nativeRuns).where(and(eq(nativeRuns.userId, userId), eq(nativeRuns.strategyId, "BERTO_GOLDEN_SETUP"))),
    db.select().from(nativeRuns).where(and(eq(nativeRuns.userId, userId), eq(nativeRuns.strategyId, BERTO_DAX_DEMO_ID))),
    getBertoDemoReport(userId), getBertoDemoReport(userId, BERTO_DAX_DEMO_ID), mt5OutboundStore.listDevices(userId),
  ]);
  const main = mainRows[0], state = main?.state as { initialBalance?: number; currency?: string } | undefined;
  const daxState = daxRows[0]?.state as { initialBalance?: number } | undefined;
  const device = devices.find(d => d.deviceId === main?.deviceId);
  const sourceOnline = !!device?.lastSeenAt && device.status === "paired" &&
    Date.now() - device.lastSeenAt.getTime() <= 30000 && device.lastSeenAt.getTime() <= Date.now() + 5000;
  const nativeAccount = await readNativeAccount({ userId, deviceId: device?.deviceId,
    accountId: main?.accountId, online: sourceOnline, state: main?.state });
  const persistedPositionMetrics = bertoPositionMetrics(main?.state, main?.accountId,
    BERTO_MAIN_ID, state?.currency);
  const directPositionRead = nativeAccount.status === "READY"
    ? readDirectBertoPositions({ userId, deviceId: device?.deviceId, accountId: main?.accountId,
      currency: nativeAccount.currency ?? state?.currency, online: sourceOnline })
    : undefined;
  const directMetric = directPositionRead?.metrics;
  const preferDirect = directMetric?.status === "READY" &&
    (persistedPositionMetrics.status !== "READY" ||
      Date.parse(directMetric.observedAt ?? "") > Date.parse(persistedPositionMetrics.observedAt ?? ""));
  const selectedPositionMetrics = preferDirect ? directMetric : persistedPositionMetrics;
  const selectedNativePositions = preferDirect ? directPositionRead?.positions : undefined;
  // Account reads may await the bridge: qualify freshness again at response time.
  native.positionMetrics = selectedPositionMetrics;
  if (selectedPositionMetrics.status === "READY") {
    nativeAccount.strategyOpenPnl = selectedPositionMetrics.openPnl;
    nativeAccount.strategyObservedAt = selectedPositionMetrics.observedAt;
  }
  const berto3Demo = { report: daxNative, metrics: bertoVariantMetrics(daxNative, daxState?.initialBalance) };
  const simulations: BertoSimulationPortfolio[] = PAPER_IDS.map(id => {
    const row = saved.find(r => r.strategyId === id), book = row?.state as PaperBook | undefined;
    const method = simulationMethod(id, book?.bertoSettings);
    const ownTrades = ledger.filter(t => t.strategyId === id).map(t => t.evidence as BertoSimulationTrade);
    const activeGroups = new Set(book?.positions.map(p => p.group) ?? []);
    const completed = ownTrades.filter(t => !activeGroups.has(t.group));
    const stats = paperStatistics(completed);
    return { ...method, strategyId: id, enabled: row?.enabled ?? false, phase: row?.phase ?? "NOT_STARTED",
      reason: row?.reason ?? null, dataHealth: readBotDataHealth(book), brokerSymbol: row?.brokerSymbol ?? null,
      initialCapital: row?.initialCapital ?? null, currency: row?.currency ?? null,
      balance: book?.cash ?? null, equity: book?.equity ?? null,
      netProfit: row && book ? book.cash - row.initialCapital : null,
      netReturnPct: row && book ? (book.cash - row.initialCapital) / row.initialCapital * 100 : null,
      maxDrawdownPct: book?.maxDrawdown ?? null, ...stats,
      startedAt: row?.startedAt.toISOString() ?? null, lastCycleAt: row?.lastCycleAt?.toISOString() ?? null,
      commissionPerLot: row?.commissionPerLot ?? 0, slippagePoints: row?.slippagePoints ?? 0,
      positions: book?.positions ?? [], trades: ownTrades.slice(0, 100) };
  });
  return { executionMode: "INTERNAL_SIMULATION", liveEnabled: false, native,
    fiveBrains: await getSharedFiveBrains(userId),
    nativeMetrics: bertoVariantMetrics(native, state?.initialBalance), berto3Demo, nativeAccount, simulations,
    mt4Execution: await getBertoMt4Report(userId),
    capitalUsage: await getBotCapitalUsage({ userId, rows: saved, main, native, device,
      nativePositions: selectedNativePositions }),
    marketSessions: getBertoMarketSessions(new Date()),
    sourceDevice: device?.displayName ?? null,
    sourceOnline,
    capitalDefault: state?.initialBalance && state.initialBalance > 0 ? state.initialBalance : 10000,
    currency: state?.currency ?? null,
    warnings: ["PAPER_NOT_BROKER_FILLS", "STOP_FIRST_AMBIGUOUS_M1", "COSTS_CONFIGURED_NOT_BROKER_VERIFIED",
      "SWAP_LIQUIDITY_MARGIN_NOT_MODELED", "NO_AUTOMATIC_LIVE", "NATIVE_PERIOD_DIFFERS", "PAUSE_PRESERVES_HISTORY"] };
}

export type SimulationControl = { action: "start" | "pause" | "configure" | "close"; initialCapital?: number;
  brokerSymbol?: string; commissionPerLot?: number; slippagePoints?: number };
async function requestPaperClose(userId: string, id: string) {
  await db.transaction(async tx => {
    const [row] = await tx.select().from(portfolios).where(and(eq(portfolios.userId, userId),
      eq(portfolios.strategyId, id))).for("update");
    if (!row) throw new Error("La posizione del bot non è disponibile.");
    const state = row.state as { positions?: PaperPosition[]; position?: unknown; manualCloseRequestedAt?: unknown };
    const positions = Array.isArray(state.positions) ? state.positions : [];
    const hasPosition = id === FIVE_BRAINS_PAPER_ID
      ? state.position != null
      : positions.some(position =>
        position.status === "OPEN" || position.status === "PENDING");
    if (!hasPosition) throw new Error("Non risulta una posizione attiva da chiudere.");
    if (id !== FIVE_BRAINS_PAPER_ID && positions.length && positions.every(position => position.status === "PENDING")) {
      const nextState = { ...state, positions: [] };
      delete nextState.manualCloseRequestedAt;
      await tx.update(portfolios).set({ enabled: false, state: nextState, phase: "PAUSED",
        reason: "Ingressi PAPER pendenti annullati; il bot è sospeso.", leaseOwner: null, leaseUntil: null })
        .where(eq(portfolios.id, row.id));
      return;
    }
    if (typeof state.manualCloseRequestedAt === "string") return;
    await tx.update(portfolios).set({
      enabled: false,
      state: { ...state, manualCloseRequestedAt: new Date().toISOString() },
      phase: "CLOSING",
      reason: "Chiusura manuale richiesta; attendo un prezzo Axi recente e verificato. Il bot è sospeso.",
    }).where(eq(portfolios.id, row.id));
  });
}

export async function controlSimulation(userId: string, id: string, input: SimulationControl) {
  if (id !== "ALL" && id !== FIVE_BRAINS_PAPER_ID && !paperId(id)) throw new Error("Strategia simulata sconosciuta.");
  if (input.action === "close") {
    if (id === "ALL") throw new Error("Chiudi una posizione alla volta, dal relativo bot.");
    await requestPaperClose(userId, id);
    wakePaperScheduler?.();
    return;
  }
  // Preserve BERTO bulk configuration/capital semantics. ALL pause also stops
  // new Five Brains entries; its independent capital is never rewritten.
  const ids = id === "ALL" ? [...PAPER_IDS, ...(input.action === "pause" ? [FIVE_BRAINS_PAPER_ID, "STATISTICAL_MEAN_REVERSION_V1"] : [])] : [id];
  if (id === "ALL" && input.action === "configure") throw new Error("Configura un simbolo alla volta.");
  if (input.action === "pause") {
    for (const method of ids) {
      const hasExposure = sql`jsonb_array_length(COALESCE(${portfolios.state}->'positions','[]'::jsonb)) > 0 OR ${portfolios.state}->'position'->>'side' IS NOT NULL`;
      const reasonOpen = method === FIVE_BRAINS_PAPER_ID
        ? `${FIVE_BRAINS_MANUAL_PAUSE_PREFIX}; la posizione PAPER esistente resta gestita.`
        : "Nessun nuovo ingresso; gestione simulata delle posizioni già aperte.";
      const reasonClosed = method === FIVE_BRAINS_PAPER_ID
        ? `${FIVE_BRAINS_MANUAL_PAUSE_PREFIX}; storico conservato.`
        : "Simulazione in pausa; storico conservato.";
      await db.update(portfolios).set({ enabled: false,
      phase: sql`CASE WHEN jsonb_array_length(COALESCE(${portfolios.state}->'positions','[]'::jsonb)) > 0 OR ${portfolios.state}->'position'->>'side' IS NOT NULL THEN 'PAUSING' ELSE 'PAUSED' END`,
      reason: sql`CASE WHEN ${hasExposure} THEN ${reasonOpen} ELSE ${reasonClosed} END`, leaseOwner: null, leaseUntil: null })
      .where(and(eq(portfolios.userId, userId), eq(portfolios.strategyId, method)));
    }
    wakePaperScheduler?.();
    return;
  }
  const { device, main } = await source(userId), nativeState = main?.state as { initialBalance?: number; currency?: string } | undefined;
  if (!main || !nativeState?.currency) throw new Error("Avvia prima la lettura DEMO di BERTO per verificare conto e valuta.");
  const bertoPaperSettings = ids.includes(BERTO_MAIN_PAPER_ID) && input.action === "start"
    ? await getBertoSettings(userId) : undefined;
  if (ids.includes(FIVE_BRAINS_PAPER_ID)) {
    if (input.action === "configure" || input.initialCapital !== undefined || input.brokerSymbol !== undefined ||
      input.commissionPerLot !== undefined || input.slippagePoints !== undefined) {
      throw new Error("Five Brains mantiene le proprie regole approvate: EUR 5.000, rischio massimo 2%, stop ATR(14) M5.");
    }
    await configureSharedFiveBrains({ userId, deviceId: device.deviceId, accountId: main.accountId,
      currency: nativeState.currency, enabled: input.action === "start" });
    if (id === FIVE_BRAINS_PAPER_ID) {
      wakePaperScheduler?.();
      return;
    }
  }
  const capital = input.initialCapital ?? (nativeState.initialBalance && nativeState.initialBalance > 0 ? nativeState.initialBalance : 10000);
  let selected: string | undefined;
  if (input.brokerSymbol) {
    const inventory = await getSimulationSymbols(userId);
    if (!inventory.symbols.some(s => s.brokerSymbol === input.brokerSymbol)) throw new Error("Scegli un simbolo esatto dall’inventario MT5.");
    selected = input.brokerSymbol;
  }
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), 868499)`);
    for (const method of ids) {
      if (!paperId(method)) continue;
      const [old] = await tx.select().from(portfolios).where(and(eq(portfolios.userId, userId), eq(portfolios.strategyId, method)));
      if (input.action === "start" && old &&
        typeof (old.state as PaperBook).manualCloseRequestedAt === "string") {
        throw new Error("Attendi la conferma della chiusura prima di riavviare la simulazione.");
      }
      if (input.action === "configure" && old && (old.enabled || (old.state as PaperBook).positions.length)) {
        throw new Error("Sospendi la simulazione e attendi la chiusura delle sue posizioni prima di cambiare configurazione.");
      }
      if (old && (old.accountId !== main.accountId || old.deviceId !== device.deviceId)) {
        throw new Error("La sorgente di questo confronto è cambiata: nessuna migrazione automatica tra conti o PC.");
      }
      if (old && ((input.initialCapital !== undefined && input.initialCapital !== old.initialCapital) ||
        (selected && old.brokerSymbol && selected !== old.brokerSymbol))) {
        throw new Error("Capitale e simbolo di uno storico esistente non possono essere riscritti.");
      }
      const brokerSymbol = selected ?? old?.brokerSymbol ?? null;
      const mapped = simulationMethod(method).symbol === "US500" || brokerSymbol !== null;
      const enabled = input.action === "start";
      const nextBook = old?.state as PaperBook | undefined;
      const nextState = enabled && !old?.enabled
        ? { ...(nextBook ?? initialPaperBook(capital)), activeFrom: new Date().toISOString(),
            ...(method === BERTO_MAIN_PAPER_ID && bertoPaperSettings && !nextBook?.positions.length
              ? { bertoSettings: bertoPaperSettings } : {}) }
        : nextBook;
      const values = { brokerSymbol, enabled,
        ...(nextState ? { state: nextState } : {}),
        phase: enabled ? mapped ? "WAIT_DATA" : "WAIT_MAPPING" : "PAUSED",
        reason: enabled ? mapped ? "Attendo dati Axi DEMO verificati; nessun ordine sarà inviato." : "Seleziona il simbolo esatto del broker." :
          "Configurazione salvata; simulazione in pausa.",
        ...(input.commissionPerLot !== undefined ? { commissionPerLot: input.commissionPerLot } : {}),
        ...(input.slippagePoints !== undefined ? { slippagePoints: input.slippagePoints } : {}),
        leaseOwner: null, leaseUntil: null };
      await tx.insert(portfolios).values({ id: identity(userId, method), userId, strategyId: method,
        deviceId: device.deviceId, accountId: main.accountId, initialCapital: capital, currency: nativeState.currency!,
        state: initialPaperBook(capital), ...values }).onConflictDoUpdate({ target: portfolios.id, set: values });
    }
  });
  wakePaperScheduler?.();
}

type Snapshot = { accountId: string; environment: string; readOnly: boolean; observedAt: string; currency: string; brokerSymbol: string;
  bid: number; ask: number; quoteTime: number; pointValue: number; pip: number;
  minimumLot: number; maximumLot: number; lotStep: number; closedBars?: boolean;
  bars: Record<"m1" | "m5" | "m15" | "d1", { time: number; open: number; high: number; low: number; close: number }[]> &
    Partial<Record<"h1", { time: number; open: number; high: number; low: number; close: number }[]>> };
export function validatePaperSnapshot(raw: unknown, accountId: string, currency: string, now: Date) {
  const s = raw as Snapshot;
  if (!s || s.accountId !== accountId || s.environment !== "DEMO" || s.readOnly !== true || s.currency !== currency ||
    !Number.isFinite(Date.parse(s.observedAt)) || Math.abs(now.getTime() - Date.parse(s.observedAt)) > 15000 ||
    ![s.bid, s.ask, s.quoteTime, s.pointValue, s.pip, s.minimumLot, s.maximumLot, s.lotStep]
      .every(v => typeof v === "number" && Number.isFinite(v) && v > 0) ||
    s.ask < s.bid || s.maximumLot < s.minimumLot || typeof s.brokerSymbol !== "string" || !s.brokerSymbol) {
    throw new Error("Sorgente Axi DEMO non verificata: nessun dato sintetico sostitutivo.");
  }
  const quote = Date.parse(axiServerTimestampToUtc(new Date(s.quoteTime * 1000).toISOString()));
  if (now.getTime() - quote > AXI_MAX_QUOTE_AGE_MS || quote > now.getTime() + 1000) {
    throw new Error(`WAIT_QUOTE: prezzo oltre il limite di ${AXI_MAX_QUOTE_AGE_MS / 1000} secondi.`);
  }
  const bars = {} as Record<"m1" | "m5" | "m15" | "d1" | "h1", GuideBar[]>;
  for (const frame of ["m1", "m5", "m15", "d1", "h1"] as const) {
    if (frame === "h1" && !Array.isArray(s.bars?.h1)) { bars.h1 = []; continue; }
    if (!Array.isArray(s.bars?.[frame])) throw new Error("Storico nativo mancante.");
    const nativeRows = frame === "m1" || s.closedBars ? s.bars[frame] : s.bars[frame].slice(0, -1);
    bars[frame] = nativeRows.map(({ time, ...bar }) => ({ ...bar,
      timestamp: axiServerTimestampToUtc(new Date(time * 1000).toISOString()) }))
      .filter(b => frame === "m1" ? true :
        Date.parse(b.timestamp) + ({ m5: 300000, m15: 900000, d1: 86400000, h1: 3600000 }[frame] ?? 0) <= now.getTime());
    assertGuideBars(bars[frame], now);
  }
  const latest = bars.m1.at(-1);
  if (!latest || now.getTime() - Date.parse(latest.timestamp) > 120000) throw new Error("M1 corrente non disponibile.");
  return { ...s, ...bars, quoteAt: new Date(quote).toISOString(),
    closedThrough: new Date((Math.min(Math.floor(quote / 60000), Math.floor(now.getTime() / 60000)) - 1) * 60000).toISOString() };
}
export async function runSimulation(row: Portfolio, lease: string, readMarket?: () => Promise<unknown>) {
  if (!paperId(row.strategyId)) throw new Error("Metodo sconosciuto.");
  const device = await mt5OutboundStore.getDevice(row.deviceId);
  if (!device || device.clerkUserId !== row.userId || device.status !== "paired") throw new Error("Bridge non più associato.");
  const closeRequested = typeof (row.state as PaperBook).manualCloseRequestedAt === "string";
  if (!await hasStrategyEntitlement(row.userId, "BERTO_GOLDEN_SETUP") && !closeRequested) {
    throw new Error("Permesso BERTO richiesto.");
  }
  const now = new Date();
  const cal = resolveNyseSessions(clock(now, "America/New_York").date);
  let qqq, usa, qqqReason: string | undefined;
  const mainSettings = row.strategyId === BERTO_MAIN_PAPER_ID
    ? (row.state as PaperBook).bertoSettings : undefined;
  if (row.strategyId === BERTO_MAIN_PAPER_ID && !mainSettings && !closeRequested) {
    throw new Error("Configurazione BERTO 1 PAPER mancante; nessuna operatività simulata.");
  }
  if (!closeRequested && cal.state === "READY") {
    const nyseExitAt = cal.current.forcedExitAt!;
    usa = { openAt: cal.current.openAt!,
      exitAt: row.strategyId === BERTO_MAIN_PAPER_ID
        ? new Date(Math.min(Date.parse(nyseExitAt),
            Date.parse(localUtc(clock(now, "Europe/Rome").date, "21:55")))).toISOString()
        : nyseExitAt,
      halfDay: cal.current.kind === "HALF_DAY" };
    if ([BERTO_MAIN_PAPER_ID, "BERTO_VARIANT_2", "BERTO_FADE_QQQ", "BERTO_STRADDLE_QQQ", "BERTO_VARIANT_10"].includes(row.strategyId)) {
      const answer = await qqqSource.getPreviousDaily({ sessionDate: cal.current.date, previousSessionDate: cal.previous.date,
        sessionKind: cal.current.kind as "REGULAR" | "HALF_DAY", previousSessionKind: cal.previous.kind as "REGULAR" | "HALF_DAY",
        dataSource: row.strategyId === BERTO_MAIN_PAPER_ID ? mainSettings!.dataSource : "YAHOO", now });
      if (answer.state === "READY") qqq = answer.data.candle;
      else qqqReason = `WAIT_DATA: dato QQQ precedente non verificato: ${answer.reason}`;
    }
  }
  const feedStrategyId = row.strategyId === BERTO_MAIN_PAPER_ID ? BERTO_MAIN_ID : row.strategyId;
  const snapshot = validatePaperSnapshot(await (readMarket ? readMarket() : sharedFeed.snapshot({ deviceId: row.deviceId, accountId: row.accountId,
    currency: row.currency, strategyId: feedStrategyId, symbol: simulationMethod(row.strategyId, mainSettings).symbol,
    brokerSymbol: row.brokerSymbol })), row.accountId, row.currency, new Date());
  assertSimulationFrames(snapshot, feedStrategyId, simulationMethod(row.strategyId, mainSettings).symbol);
  if (row.brokerSymbol && snapshot.brokerSymbol !== row.brokerSymbol) throw new Error("Simbolo ricevuto diverso dalla mappatura scelta.");
  const market: PaperMarket = { ...snapshot, now: new Date(),
    activatedAt: new Date((row.state as PaperBook).activeFrom ?? row.startedAt),
    qqqCandle: qqq, qqq, usa };
  // Recheck freshness after the potentially slow provider request.
  validatePaperSnapshot(snapshot, row.accountId, row.currency, market.now);
  const advanced = advancePaper({ id: row.strategyId, owner: row.userId, enabled: row.enabled,
    book: row.state as PaperBook, market, commission: row.commissionPerLot, slippage: row.slippagePoints,
    manualClose: closeRequested });
  await db.transaction(async tx => {
    const [current] = await tx.select().from(portfolios).where(and(eq(portfolios.id, row.id),
      eq(portfolios.leaseOwner, lease), sql`${portfolios.leaseUntil} > now()`)).for("update");
    if (!current) return;
    const currentBook = current.state as PaperBook;
    const currentCloseRequested = typeof currentBook.manualCloseRequestedAt === "string";
    const committed = currentCloseRequested
      ? advancePaper({ id: row.strategyId as PaperId, owner: row.userId, enabled: false, book: currentBook,
          market: { ...market, now: new Date() }, commission: current.commissionPerLot,
          slippage: current.slippagePoints, manualClose: true })
      : advanced;
    const operationalPhase = committed.waitPhase ?? (committed.ready ? "MONITORING" : "WAIT_DATA");
    const reason = !committed.ready && !committed.waitPhase && qqqReason ? qqqReason : committed.message;
    const verifiedHealth = verifiedBotData(currentBook, snapshot.quoteAt, operationalPhase);
    const previousHealth = readBotDataHealth(currentBook);
    const state = { ...committed.book,
      dataHealth: !committed.ready && !committed.waitPhase
        ? failedBotData({ dataHealth: { ...verifiedHealth, operationalPhase: previousHealth.operationalPhase,
            issueSince: previousHealth.issueSince } }, reason)
        : verifiedHealth };
    const updated = await tx.update(portfolios).set({ state, lastCycleAt: new Date(),
      brokerSymbol: row.brokerSymbol ?? snapshot.brokerSymbol,
      phase: currentCloseRequested ? committed.book.positions.length ? "CLOSING" : "PAUSED"
        : current.enabled ? committed.waitPhase ?? (committed.ready ? "MONITORING" : "WAIT_DATA")
          : committed.book.positions.length ? "PAUSING" : "PAUSED",
      reason,
      leaseOwner: null, leaseUntil: null })
      .where(and(eq(portfolios.id, row.id), eq(portfolios.leaseOwner, lease))).returning();
    if (!updated.length) return;
    for (const trade of committed.trades) await tx.insert(trades).values({ id: trade.id, userId: row.userId,
      strategyId: row.strategyId, closedAt: new Date(trade.closedAt), evidence: trade }).onConflictDoNothing();
  });
}
export function startSimulationScheduler() {
  startSharedMarketFeed();
  // Independent PAPER worker: slow H1/H4 reads must never hold up the BERTO cycle.
  void import("./andrea9-service").then(({ startAndrea9Scheduler }) => startAndrea9Scheduler())
    .catch(err => logger.error({ err }, "Andrea9 scheduler could not start"));
  let sampleEpoch = 0;
  let nextEnrollment = 0;
  let allWaitingForEntryWindow = false;
  let scheduledWakeTimer: ReturnType<typeof setTimeout> | undefined;
  let scheduledWakeAt = Number.POSITIVE_INFINITY;
  const scheduledWakeTimes = new Set<number>();
  let wake: () => Promise<void> = async () => {};
  const armNextWake = () => {
    const next = Math.min(...scheduledWakeTimes);
    if (!Number.isFinite(next) || scheduledWakeTimer && next === scheduledWakeAt) return;
    if (scheduledWakeTimer) clearTimeout(scheduledWakeTimer);
    scheduledWakeAt = next;
    scheduledWakeTimer = setTimeout(() => {
      scheduledWakeTimes.delete(next);
      scheduledWakeTimer = undefined;
      scheduledWakeAt = Number.POSITIVE_INFINITY;
      allWaitingForEntryWindow = false;
      void wake();
      armNextWake();
    }, Math.max(1, next - Date.now()));
    scheduledWakeTimer.unref?.();
  };
  const scheduleWakeAt = (timestamp: number) => {
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) return;
    scheduledWakeTimes.add(timestamp);
    armNextWake();
  };
  const tick = async () => {
    try {
      // Owner-authorized shared infrastructure: existing BERTO PAPER users get
      // Five Brains on the same source. Never restart a paused existing book.
      const active = Date.now() >= nextEnrollment
        ? await db.select().from(portfolios).where(eq(portfolios.enabled, true)).limit(100) : [];
      nextEnrollment = active.length ? Date.now() + 60_000 : nextEnrollment;
      const owners = new Set<string>();
      for (const row of active) {
        if (!paperId(row.strategyId) || owners.has(row.userId)) continue;
        owners.add(row.userId);
        if (!await hasStrategyEntitlement(row.userId, "BERTO_GOLDEN_SETUP")) continue;
        try {
          const { main, device } = await source(row.userId);
          const currency = (main?.state as { currency?: string } | undefined)?.currency;
          if (main && currency && main.accountId === row.accountId && device.deviceId === row.deviceId) {
            await configureSharedFiveBrains({ userId: row.userId, accountId: main.accountId,
              deviceId: device.deviceId, currency, enabled: true, onlyIfMissing: true });
          }
        } catch (error) { logger.warn({ err: error }, "Five Brains awaits the existing BERTO PAPER source"); }
      }
      const now = new Date();
      const candidates = await db.select().from(portfolios).where(and(or(eq(portfolios.enabled, true),
        sql`jsonb_array_length(COALESCE(${portfolios.state}->'positions','[]'::jsonb)) > 0`,
        sql`${portfolios.state}->'position'->>'side' IS NOT NULL`),
        or(isNull(portfolios.leaseUntil), lte(portfolios.leaseUntil, now)))).limit(100);
      // One read per account/asset per cycle, not one read per strategy.
      // Different explicitly selected contracts must never be mixed.
      const groups = new Map<string, Portfolio[]>();
      let eligibleCount = 0;
      for (const candidate of candidates) {
        if (!paperId(candidate.strategyId) && candidate.strategyId !== FIVE_BRAINS_PAPER_ID) continue;
        const symbol = candidate.strategyId === FIVE_BRAINS_PAPER_ID
          ? selectFiveBrainsMarket(candidate.state as Parameters<typeof selectFiveBrainsMarket>[0]) : simulationMethod(candidate.strategyId as PaperId,
            (candidate.state as PaperBook).bertoSettings).symbol;
        const state = candidate.state as { position?: unknown; positions?: unknown[] };
        const closePending = typeof (candidate.state as { manualCloseRequestedAt?: unknown }).manualCloseRequestedAt === "string";
        const hasOpenPosition = candidate.strategyId === FIVE_BRAINS_PAPER_ID
          ? Boolean(state.position)
          : Array.isArray(state.positions) && state.positions.length > 0;
        const deferral = getPaperReadDeferral(candidate.strategyId, symbol, hasOpenPosition, now);
        if (deferral) {
          const leaseUntil = new Date(Math.max(deferral.wakeAt.getTime(), now.getTime() + 1000));
          await db.update(portfolios).set({ phase: closePending ? "CLOSING" : "WAIT_SESSION",
            reason: closePending ? `Chiusura in attesa: ${deferral.reason}` : deferral.reason,
            leaseOwner: null, leaseUntil })
            .where(and(eq(portfolios.id, candidate.id),
              or(isNull(portfolios.leaseOwner), lte(portfolios.leaseUntil, now))));
          scheduleWakeAt(leaseUntil.getTime());
          continue;
        }
        eligibleCount++;
        const key = JSON.stringify([candidate.userId, candidate.deviceId, candidate.accountId,
          candidate.currency, symbol]);
        groups.set(key, [...(groups.get(key) ?? []), candidate]);
      }
      allWaitingForEntryWindow = eligibleCount === 0;
      const batches = [...groups.values()];
      // Acquisition is autonomous. Each group consumes the common sample;
      // slow strategy/news evaluation must not serialize the other bots.
      for (const group of batches) {
        const selected = [...new Set(group.filter(c => {
          if (c.strategyId !== FIVE_BRAINS_PAPER_ID || !c.brokerSymbol) return !!c.brokerSymbol;
          const state = c.state as { position?: { symbol?: string } | null;
            runtime?: { symbol?: unknown; scanNextSymbol?: unknown } };
          const symbol = selectFiveBrainsMarket(state);
          if (state.position) return fiveBrainsMarket(state.position.symbol) === symbol;
          return state.runtime?.symbol === symbol || state.runtime?.symbol === undefined && symbol === "US500";
        }).map(c => c.brokerSymbol).filter((v): v is string => !!v))];
        const marketReads = new Map<string, Promise<unknown>>();
        const readMarket = (c: Portfolio, fiveBrainsSymbol?: string) => {
          const isFiveBrains = c.strategyId === FIVE_BRAINS_PAPER_ID;
          const symbol = isFiveBrains ? fiveBrainsSymbol ??
            selectFiveBrainsMarket(c.state as Parameters<typeof selectFiveBrainsMarket>[0])
            : simulationMethod(c.strategyId as PaperId, (c.state as PaperBook).bertoSettings).symbol;
          const position = (c.state as { position?: { symbol?: string } | null }).position;
          const brokerSymbol = isFiveBrains ? position && fiveBrainsMarket(position.symbol) === symbol ? c.brokerSymbol : null
            : c.brokerSymbol ?? (selected.length === 1 ? selected[0] : null);
          const key = JSON.stringify([symbol, brokerSymbol]);
          let pending = marketReads.get(key);
          if (!pending) {
            const feedStrategyId = c.strategyId === BERTO_MAIN_PAPER_ID ? BERTO_MAIN_ID : c.strategyId;
            pending = sharedFeed.snapshot({ deviceId: c.deviceId, accountId: c.accountId, currency: c.currency,
              strategyId: feedStrategyId, symbol, brokerSymbol });
            marketReads.set(key, pending);
          }
          // No strategy may mutate another strategy's market snapshot.
          return pending.then(value => structuredClone(value));
        };
        void Promise.all(group.map(async c => {
        const epoch = sampleEpoch;
        const lease = randomUUID();
        const [row] = await db.update(portfolios).set({ leaseOwner: lease, leaseUntil: new Date(Date.now() + 60000) })
          .where(and(eq(portfolios.id, c.id), or(isNull(portfolios.leaseUntil), lt(portfolios.leaseUntil, new Date())))).returning();
        if (!row) return;
        try {
          if (row.strategyId === FIVE_BRAINS_PAPER_ID) {
            const { main, device } = await source(row.userId);
            if (!main || main.accountId !== row.accountId || device.deviceId !== row.deviceId) {
              throw new Error("Sorgente PAPER Five Brains diversa dal collegamento BERTO verificato.");
            }
            const closePending = typeof (row.state as { manualCloseRequestedAt?: unknown }).manualCloseRequestedAt === "string";
            if (!await hasStrategyEntitlement(row.userId, "BERTO_GOLDEN_SETUP") && !closePending) {
              throw new Error("Permesso simulazioni BERTO richiesto.");
            }
            await runSharedFiveBrains(row, lease, symbol => readMarket(row, symbol));
          } else await runSimulation(row, lease, () => readMarket(row));
        }
        catch (error) {
          const message = error instanceof Error ? error.message : "Dati non disponibili.";
          const closePending = typeof (row.state as { manualCloseRequestedAt?: unknown }).manualCloseRequestedAt === "string";
          const retryAt = paperConsumerRetryAt(message, Date.now());
          await db.update(portfolios).set({ phase: closePending ? "CLOSING" : message.startsWith("WAIT_MAPPING") ? "WAIT_MAPPING" :
            message.startsWith("WAIT_QUOTE") ? "WAIT_QUOTE" : "WAIT_DATA",
            state: sql`${portfolios.state} || ${JSON.stringify({ dataHealth: failedBotData(row.state, message) })}::jsonb`,
            reason: closePending ? `Chiusura in attesa: ${message}` : message, lastCycleAt: new Date(), leaseOwner: null,
            leaseUntil: retryAt })
            .where(and(eq(portfolios.id, row.id), eq(portfolios.leaseOwner, lease)));
          if (retryAt) scheduleWakeAt(retryAt.getTime());
        }
        finally {
          // Discovery may have seen this strategy's active lease when the new
          // sample arrived. Retry after release, with a new market-read group.
          if (epoch !== sampleEpoch) void wake();
        }
        })).catch(error => logger.error({ err: error }, "Shared market consumers could not acquire their strategy leases"));
      }
    } catch (error) {
      allWaitingForEntryWindow = false;
      logger.error({ err: error }, "Internal paper scheduler unavailable; no broker execution exists in this path");
    }
  };
  wake = createSampleDrivenRunner(tick,
    err => logger.error({ err }, "PAPER sample wake failed"));
  wakePaperScheduler = () => {
    allWaitingForEntryWindow = false;
    void wake();
  };
  sharedMarketFeed.onSample(() => {
    sampleEpoch++;
    if (!allWaitingForEntryWindow) void wake();
  });
  // New market samples wake eligible bots immediately. This low-rate watchdog
  // covers bridge outages and external state changes without a three-second scan.
  const interval = setInterval(() => { allWaitingForEntryWindow = false; void wake(); }, 30000);
  interval.unref();
  void wake();
}
