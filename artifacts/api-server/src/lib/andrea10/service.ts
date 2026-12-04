import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, andrea10RunsTable, andrea10TradesTable, andrea10PaperRunsTable, andrea10PaperTradesTable, andrea10EventsTable as events,
  mt5ExecutionSelectionsTable as selections, mt5OutboundDevicesTable as devices,
  mt5OutboundCommandsTable as commands } from "@workspace/db";
import { sharedMarketFeed } from "../shared-market-feed-service";
import { resolveSharedSymbol } from "../berto-shared-feed";
import { StrategyModeManager } from "../strategyModeManager";
import { Mt5OutboundService } from "../broker/outbound-store";
import { mt5OutboundStore } from "../broker/outbound-postgres-store";
import { logger } from "../logger";
import { approveRisk, BOT_ID, digest, exit, financingCost, scan, size, STRATEGY, type Costs, type Position } from "./engine";
import { market } from "./market";
import { encodeIntent, type Andrea10Intent } from "./native-command";
import { nativeStateSchema, reconcileIntent } from "./reconciliation";
import { auditEvent } from "./audit";
import { createBertoAccountReader } from "../berto-native-account";
import { createDeviceAdapter } from "../broker/execution-device";
import { loadBerto11LearningEvidence } from "../berto11-learning";
import { projectAndrea10Demo } from "./reporting";

// Read-only, account-bound reporting. Never borrow BERTO strategy results or authorizations.
const readReportingAccount = createBertoAccountReader(deviceId => createDeviceAdapter(deviceId).getAccountSnapshot());

export type Mode = "OFF" | "SIMULATION" | "DEMO";
type State = { phase: string; reason: string; costs?: Costs; signals: SignalReport[]; position?: Position; openProfit?: number; marketObservedAt?: string;
  cash?: number; initialCapital?: number; executionMode?: Mode;
  berto11Learning?: { phase: "COLLECTING" | "REDUCED" | "UNCHANGED" | "WAIT_SOURCE";
    riskMultiplier: 0.5 | 1; observations: number; excluded: number } };
type SignalReport = { symbol: string; status: string; reason: string; signalAt?: string; side?: string;
  entry?: number; stop?: number; target?: number; volume?: number; riskMultiplier?: number | null };
type Row = typeof andrea10RunsTable.$inferSelect;
type Andrea10Size = ReturnType<typeof size>;

export function scaleAndrea10PaperSize(
  base: Andrea10Size,
  multiplier: 0.5 | 1,
  minimumLot: number,
  lotStep: number,
): Andrea10Size | null {
  if (multiplier === 1) return base;
  if (!(lotStep > 0) || !(minimumLot > 0) || !(base.volume > 0)) return null;
  const volume = Number((Math.floor((base.volume * multiplier + 1e-12) / lotStep) * lotStep).toFixed(8));
  return volume < minimumLot ? null : {
    ...base, volume, riskAmount: Number((base.riskAmount * volume / base.volume).toFixed(8)),
  };
}
// Owner explicitly approved the DEMO experiment after local DEMO/hedging/FOK,
// build identity and read-only native-state checks. This is NOT profitability
// validation, a request to start, or consent inherited from BERTO.
export const ANDREA10_DEMO_EXPERIMENT_APPROVED = true;
export const DEMO_BLOCKERS: string[] = ANDREA10_DEMO_EXPERIMENT_APPROVED ? [] :
  ["Sperimentazione DEMO ANDREA10 non ancora autorizzata."];
const transport = new Mt5OutboundService(mt5OutboundStore);
const riskManager = new StrategyModeManager();
// Both channels reuse the verified engine but never share a lease or position slot.
// The PAPER instance is incapable of dispatching DEMO, including after restart.
export function createAndrea10Service(runs: typeof andrea10RunsTable,
  trades: typeof andrea10TradesTable, paperOnly = false) {
const initial = (): State => ({ phase: "OFF", reason: "ANDREA10 disattivato; nessuna autorizzazione ereditata.", signals: [] });
const stateOf = (row?: Row): State => row ? row.state as State : initial();
const modeOf = (row?: Row): Mode => row && ["OFF", "SIMULATION", "DEMO"].includes(row.mode) ? row.mode as Mode : "OFF";
const readRow = async (user: string) => (await db.select().from(runs).where(eq(runs.userId, user)).limit(1))[0];
const proofSchema = z.object({ riskAmount: z.number().positive(), margin: z.number().positive(),
  freeMargin: z.number().positive(), equity: z.number().positive(), nativeRisk: z.number().nonnegative(),
  dailyLossPct: z.number().nonnegative(), openPositionCount: z.number().int().nonnegative(),
  nativeProtected: z.boolean(), exposureSymbols: z.array(z.string()), observedAt: z.string(), entry: z.number().positive() });
const swapProofSchema = z.object({ swapPerLotPerDay: z.number().finite().nonnegative(), swapTripleDay: z.number().int().min(1).max(5) });

async function report(user: string) {
  const row = await readRow(user), state = stateOf(row);
  const [device] = !paperOnly && row?.deviceId ? await db.select().from(devices)
    .where(and(eq(devices.id, row.deviceId), eq(devices.clerkUserId, user), eq(devices.terminalType, "MT5"))).limit(1) : [];
  const contactAge = device?.lastSeenAt ? Date.now() - device.lastSeenAt.getTime() : Infinity;
  const [selected] = !paperOnly ? await db.select().from(selections)
    .where(eq(selections.userId, user)).limit(1) : [];
  const bound = !!device && !!row && selected?.deviceId === row.deviceId &&
    device.lastAccountId === row.accountId && device.status === "paired" &&
    contactAge >= -1000 && contactAge <= 30000;
  const nativeAccount = !paperOnly && row ? await readReportingAccount({
    userId: user, deviceId: device?.id, accountId: row.accountId,
    online: bound,
  }) : null;
  const markFresh = !state.position || (state.position.lastQuoteAt <= Date.now() + 1000 &&
    Date.now() - state.position.lastQuoteAt <= 10000 && state.phase === "POSITION_OPEN");
  const records = await db.select().from(trades).where(and(eq(trades.userId, user),
    row ? eq(trades.accountId, row.accountId) : sql`false`,
    eq(trades.mode, state.executionMode ?? "SIMULATION"))).orderBy(desc(trades.openedAt)).limit(100);
  const [stats] = await db.select({
    count: sql<number>`count(*)::int`,
    wins: sql<number>`count(*) FILTER (WHERE (detail->>'netProfit')::numeric > 0)::int`,
    profit: sql<string>`coalesce(sum((detail->>'netProfit')::numeric),0)`,
  }).from(trades).where(and(eq(trades.userId, user), eq(trades.status, "CLOSED"),
    row ? eq(trades.accountId, row.accountId) : sql`false`,
    eq(trades.mode, state.executionMode ?? "SIMULATION")));
  // Do not pool simulated and broker results, or figures from another account.
  const mode = modeOf(row);
  // Read already collected evidence; GET must never run execution/reconciliation.
  const [nativeCommand] = !paperOnly && bound && row ? await db.select().from(commands)
    .where(and(eq(commands.deviceId, row.deviceId), eq(commands.path, "andrea10/state")))
    .orderBy(desc(commands.createdAt)).limit(1) : [];
  const nativeDemo = !paperOnly && row ? projectAndrea10Demo({
    userId: user, accountId: row.accountId, bound, trades: records, command: nativeCommand ?? null,
    currency: nativeAccount?.status === "READY" ? nativeAccount.currency : null,
  }) : null;
  return { botId: BOT_ID, mode, phase: state.phase ?? "OFF", reason: state.reason ?? "",
    liveEnabled: false as const, demoAllowed: !paperOnly && ANDREA10_DEMO_EXPERIMENT_APPROVED, blockers: [...DEMO_BLOCKERS],
    signals: state.signals ?? [], trades: records.map(r => {
      const p = r.detail as Position & { netProfit?: number };
      return { id: r.id, mode: r.mode, symbol: p.symbol, side: p.side, status: r.status,
        openedAt: r.openedAt.toISOString(), closedAt: r.closedAt?.toISOString() ?? null,
        entry: p.entry, stop: p.stop, target: p.target, volume: p.volume, netProfit: p.netProfit ?? null };
    }), closedTrades: stats?.count ?? 0, netProfit: stats?.count ? Number(stats.profit) : null,
    winRate: stats?.count ? 100 * stats.wins / stats.count : null,
    lastCycleAt: row?.lastCycleAt?.toISOString() ?? null, strategy: STRATEGY,
    initialCapital: paperOnly ? state.initialCapital ?? null : null,
    berto11Learning: paperOnly ? state.berto11Learning ?? null : null,
    nativeAccountScope: !paperOnly && row ? digest([user, row.deviceId, row.accountId]) : null,
    nativeAccount,
    nativeDemo,
    balance: paperOnly ? state.cash ?? null : null,
    openProfit: paperOnly && markFresh ? state.position ? state.openProfit ?? null : state.cash != null ? 0 : null : null,
    equity: paperOnly && markFresh && state.cash != null && (!state.position || state.openProfit != null)
      ? state.cash + (state.position ? state.openProfit! : 0) : null,
    stopRisk: paperOnly && state.cash != null ? state.position?.riskAmount ?? 0 : null,
    marketObservedAt: state.marketObservedAt ?? null,
    validation: "SPERIMENTAZIONE DEMO AUTORIZZATA; redditività fuori campione NON verificata. Avvio e consenso locale restano espliciti." };
}

async function control(user: string, input: {
  mode: Mode; confirmDemo?: boolean; commissionPerLot?: number; slippagePoints?: number;
}) {
  if (paperOnly && input.mode === "DEMO") throw new Error("Il canale simulazione non può inviare ordini DEMO.");
  if (input.mode === "DEMO" && (!ANDREA10_DEMO_EXPERIMENT_APPROVED || input.confirmDemo !== true))
    throw new Error("DEMO bloccato: autorizzazione sperimentale e conferma ANDREA10 dedicate richieste.");
  if (input.mode === "OFF") {
    await db.transaction(async tx => {
      const [row] = await tx.select().from(runs).where(eq(runs.userId, user)).for("update");
      if (!row) return;
      const state = stateOf(row);
      await tx.update(runs).set({ mode: "OFF", state: { ...state, phase: state.position ? "MANAGING_EXIT" : "OFF",
        reason: state.position ? "Ingressi fermati; gestione della posizione conservata." : "ANDREA10 disattivato." },
        // A running cycle is invalidated; it must check its lease and mode before committing.
        leaseOwner: null, leaseUntil: null, nextCycleAt: null }).where(eq(runs.userId, user));
      await tx.insert(events).values(auditEvent({ ...row, mode: "OFF" }, "CONTROL",
        { requestedMode: "OFF", positionRetained: Boolean(state.position) }));
    });
    return report(user);
  }
  if (!Number.isFinite(input.commissionPerLot) || !Number.isFinite(input.slippagePoints) ||
    input.commissionPerLot! < 0 || input.slippagePoints! < 0 || input.commissionPerLot! > 100 || input.slippagePoints! > 100)
    throw new Error("Specifica commissioni per lotto/lato e slippage per lato; non sono costi verificati automaticamente.");
  const [source] = await db.select({ deviceId: devices.id, accountId: devices.lastAccountId, lastSeen: devices.lastSeenAt })
    .from(selections).innerJoin(devices, eq(devices.id, selections.deviceId))
    .where(and(eq(selections.userId, user), eq(devices.clerkUserId, user), eq(devices.status, "paired"), eq(devices.terminalType, "MT5"))).limit(1);
  if (!source?.accountId || !source.lastSeen || Date.now() - source.lastSeen.getTime() > 30000)
    throw new Error("PC Axi selezionato non collegato; nessuna autorizzazione BERTO viene riutilizzata.");
  const sourceAccountId = source.accountId;
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user}),hashtext('ANDREA10'))`);
    const [old] = await tx.select().from(runs).where(eq(runs.userId, user)).for("update");
    const previous = stateOf(old);
    const unresolved = await tx.select({ id: trades.id }).from(trades).where(and(eq(trades.userId, user),
      or(eq(trades.status, "OPEN"), eq(trades.status, "SUBMITTING"), eq(trades.status, "UNCERTAIN")))).limit(1);
    if (unresolved.length && (old?.deviceId !== source.deviceId || old?.accountId !== source.accountId ||
      previous.executionMode !== input.mode)) throw new Error("Riconciliare la posizione esistente prima di cambiare conto o modalità.");
    if (unresolved.length && (previous.costs?.commissionPerLot !== input.commissionPerLot ||
      previous.costs?.slippagePoints !== input.slippagePoints)) throw new Error("Non modificare il modello costi di una posizione aperta.");
    const state: State = { ...previous, costs: { commissionPerLot: input.commissionPerLot!, slippagePoints: input.slippagePoints! },
      phase: "WAIT_SHARED_FEED", reason: "Attesa di dati condivisi Axi verificati.", executionMode: input.mode,
      cash: previous.cash ?? 5000, initialCapital: previous.initialCapital ?? 5000 };
    await tx.insert(runs).values({ userId: user, mode: input.mode, deviceId: source.deviceId, accountId: sourceAccountId, state })
      .onConflictDoUpdate({ target: runs.userId, set: { mode: input.mode, deviceId: source.deviceId,
        accountId: sourceAccountId, state, leaseOwner: null, leaseUntil: null, nextCycleAt: null } });
    await tx.insert(events).values(auditEvent({ userId: user, accountId: sourceAccountId, mode: input.mode },
      "CONTROL", { requestedMode: input.mode, costs: state.costs, confirmDemo: input.confirmDemo === true }));
  });
  return report(user);
}

const intentFor = (row: Row, p: Position, limits?: Awaited<ReturnType<StrategyModeManager["getRiskControls"]>>): Andrea10Intent => ({
  action: "place", requestId: digest([row.userId, row.accountId, STRATEGY, p.signalKey, "DEMO"]),
  accountId: row.accountId, brokerSymbol: p.brokerSymbol, expiresAt: new Date(Date.now() + 10000).toISOString(),
  side: p.side, entry: p.entry, stop: p.stop, target: p.target, volume: p.volume,
  commissionPerLot: p.commissionPerLot, slippagePoints: p.slippagePoints,
  ...(limits ? { riskLimits: { riskPerTradePct: Math.min(.25, limits.maxRiskPerTradePct),
    dailyLossPct: limits.maxDailyLossPct, openExposurePct: limits.maxOpenExposurePct,
    positionCount: limits.maxConcurrentPositions } } : {}),
});

/** Commit checks control version/lease AND currently selected account. OFF cannot be undone by an old cycle. */
async function commit(row: Row, lease: string, state: State, position?: Position, closing?: ReturnType<typeof exit>) {
  return db.transaction(async tx => {
    const [current] = await tx.select().from(runs).where(eq(runs.userId, row.userId)).for("update");
    if (!current || current.leaseOwner !== lease || current.mode !== row.mode || current.accountId !== row.accountId ||
      current.deviceId !== row.deviceId) return false;
    const [selected] = await tx.select().from(selections).where(eq(selections.userId, row.userId)).limit(1);
    if (selected?.deviceId !== row.deviceId) throw new Error("WAIT_SELECTED_DEVICE_CHANGED");
    if (position) {
      const active = await tx.select({ id: trades.id }).from(trades).where(and(eq(trades.userId, row.userId),
        or(eq(trades.status, "OPEN"), eq(trades.status, "SUBMITTING"), eq(trades.status, "UNCERTAIN")))).limit(1);
      if (active.length) return false;
      const inserted = await tx.insert(trades).values({ id: position.id, userId: row.userId, accountId: row.accountId,
        mode: row.mode, signalKey: position.signalKey, status: row.mode === "DEMO" ? "SUBMITTING" : "OPEN",
        detail: position, openedAt: new Date(position.openedAt) }).onConflictDoNothing().returning({ id: trades.id });
      if (!inserted.length) return false;
      await tx.insert(events).values(auditEvent(row, "ENTRY_INTENT",
        { position, status: row.mode === "DEMO" ? "SUBMITTING" : "OPEN", deviceId: row.deviceId },
        position.id, position.id)).onConflictDoNothing();
    }
    if (closing && stateOf(row).position) {
      const old = stateOf(row).position!;
      await tx.update(trades).set({ status: "CLOSED", closedAt: new Date(closing.at),
        detail: { ...old, ...closing } }).where(and(eq(trades.id, old.id), eq(trades.userId, row.userId), eq(trades.status, "OPEN")));
      await tx.insert(events).values(auditEvent(row, "PAPER_EXIT", { position: old, result: closing },
        old.id, old.id)).onConflictDoNothing();
    }
    const previous = stateOf(current);
    if (previous.phase !== state.phase || previous.reason !== state.reason ||
      JSON.stringify(previous.signals) !== JSON.stringify(state.signals)) {
      await tx.insert(events).values(auditEvent(row, "CYCLE_STATE",
        { phase: state.phase, reason: state.reason, signals: state.signals }, state.position?.id));
    }
    await tx.update(runs).set({ state, lastCycleAt: new Date(), nextCycleAt: new Date(Date.now() + 5000),
      leaseOwner: null, leaseUntil: null }).where(eq(runs.userId, row.userId));
    return true;
  });
}

async function cycle(user: string) {
  const lease = randomUUID(), now = new Date();
  const [row] = await db.update(runs).set({ leaseOwner: lease, leaseUntil: new Date(now.getTime() + 90000) })
    .where(and(eq(runs.userId, user), or(isNull(runs.leaseUntil), lt(runs.leaseUntil, now)),
      or(isNull(runs.nextCycleAt), lt(runs.nextCycleAt, now)))).returning();
  if (!row) return;
  let state = structuredClone(stateOf(row));
  if (paperOnly && (row.mode === "DEMO" || state.executionMode === "DEMO")) {
    await commit(row, lease, { ...state, phase: "BLOCKED", reason: "Modalità DEMO non ammessa nel canale PAPER." }); return;
  }
  if (row.mode === "OFF" && !state.position) {
    await commit(row, lease, { ...state, phase: "OFF", reason: "ANDREA10 disattivato." }); return;
  }
  try {
    const [device] = await db.select().from(devices).where(and(eq(devices.id, row.deviceId), eq(devices.clerkUserId, user), eq(devices.terminalType, "MT5"))).limit(1);
    if (!device || device.status !== "paired" || !device.lastSeenAt || Date.now() - device.lastSeenAt.getTime() > 30000 ||
      device.lastAccountId !== row.accountId) throw new Error("WAIT_DEVICE_RECONNECT");
    if (state.executionMode === "DEMO") {
      // Reading/reconciliation is allowed even after the release gate is closed.
      await reconcile(row, state, lease);
      if (state.position || row.mode === "OFF" || !ANDREA10_DEMO_EXPERIMENT_APPROVED) {
        await commit(row, lease, state); return;
      }
    }
    const inventory = await sharedMarketFeed.read(row.deviceId, "simulation/inventory", BOT_ID) as {
      accountId: string; environment: string; symbols: { brokerSymbol: string; description: string; symbol?: string }[] };
    if (inventory.accountId !== row.accountId || inventory.environment !== "DEMO") throw new Error("WAIT_ACCOUNT_IDENTITY");
    state.signals = [];
    if (paperOnly) {
      try {
        const evidence = await loadBerto11LearningEvidence(user, new Date().toISOString());
        state.berto11Learning = { phase: evidence.phase, riskMultiplier: evidence.riskMultiplier,
          observations: evidence.outcomes.length, excluded: evidence.excluded };
      } catch {
        state.berto11Learning = { phase: "WAIT_SOURCE", riskMultiplier: 1, observations: 0, excluded: 0 };
      }
    }
    for (const symbol of ["US500", "NASDAQ"]) {
      try {
      if (state.position && state.position.symbol !== symbol) continue;
      const mapping = resolveSharedSymbol(inventory.symbols, symbol, symbol === "US500" ? "US500" : "USTECH");
      const costs = state.costs;
      if (!costs) throw new Error("WAIT_COST_MODEL");
      const query = new URLSearchParams({ symbol, brokerSymbol: mapping.brokerSymbol,
        riskBudget: String(Math.max(.01, (state.cash ?? 5000) * .0025)), atrPeriod: "14",
        stopAtr: "2", slippageAtr: ".01", commissionPerLot: String(costs.commissionPerLot) });
      const raw = await sharedMarketFeed.read(row.deviceId, `simulation/statistical-data?${query}`, BOT_ID);
      const m = market(raw, row.accountId, mapping.brokerSymbol, Date.now());
      state.marketObservedAt = new Date(m.quote.at).toISOString();
      if (state.position) {
        const closed = exit(state.position, m.quote, Date.now(), m.contract.pointValue);
        if (closed) {
          state.cash = (state.cash ?? 5000) + closed.netProfit;
          state.openProfit = 0;
          delete state.position;
          state.phase = row.mode === "OFF" ? "OFF" : "WAIT_NEXT_SIGNAL";
          state.reason = `Posizione simulata chiusa: ${closed.reason}.`;
          await commit(row, lease, state, undefined, closed); return;
        }
        state.position.lastQuoteAt = Math.max(state.position.lastQuoteAt, m.quote.at);
        // Executable side, with the same explicit cost reserves as the exit engine.
        const p = state.position;
        const mark = p.side === "BUY" ? m.quote.bid : m.quote.ask;
        state.openProfit = (mark - p.entry) * (p.side === "BUY" ? 1 : -1) *
          m.contract.pointValue * p.volume - 2 * p.commissionPerLot * p.volume -
          p.slippagePoints * m.contract.pointValue * p.volume - financingCost(p, m.quote.at);
        state.phase = "POSITION_OPEN"; state.reason = "Protezione stop/target su quotazioni eseguibili verificate.";
        await commit(row, lease, state); return;
      }
      if (row.mode === "OFF") break;
      const result = scan(symbol, m.bars, Date.now(), m.quote.at);
      const sourceMultiplier = paperOnly && symbol === "US500" ? state.berto11Learning?.riskMultiplier ?? 1 : 1;
      const signalReport: SignalReport = { symbol, status: "WAIT", reason: result.reason,
        riskMultiplier: paperOnly && symbol === "US500" ? sourceMultiplier : null };
      state.signals.push(signalReport);
      if (!result.signal) continue;
      const signal = result.signal;
       await db.insert(events).values(auditEvent(row, "SIGNAL", { signal, quote: m.quote,
         contract: m.contract, costs, strategy: STRATEGY }, signal.key, signal.key,
         new Date(m.quote.at))).onConflictDoNothing();
      const rawSized = size(signal, m.quote, m.contract, costs, Math.min(state.cash ?? 5000, m.equity), Date.now());
      const sized = scaleAndrea10PaperSize(rawSized, sourceMultiplier,
        m.contract.minimumLot, m.contract.lotStep);
      if (!sized) {
        signalReport.status = "RISK_BLOCK";
        signalReport.reason = "La riduzione PAPER appresa da BERTO11 scenderebbe sotto il lotto minimo MT5.";
        continue;
      }
      const p: Position = { id: digest([user, row.accountId, row.mode, signal.key]), symbol,
        brokerSymbol: mapping.brokerSymbol, side: signal.side, ...sized, value: m.contract.pointValue, ...costs,
        openedAt: new Date(m.quote.at).toISOString(), signalKey: signal.key, lastQuoteAt: m.quote.at };
      Object.assign(signalReport, { side: p.side, signalAt: new Date(signal.signalAt).toISOString(), ...sized });
      // Exact native sizing for this breakout stop, not Andrea9's ATR-stop proof.
      const encoded = encodeIntent(intentFor(row, p));
      const rawProof = await transport.request(row.deviceId, `andrea10/preflight?intent=${encoded}`, 10000);
      const proof = proofSchema.parse(rawProof);
      Object.assign(p, swapProofSchema.parse(rawProof));
      if (Math.abs(Date.now() - Date.parse(proof.observedAt)) > 10000 || !Number.isFinite(Date.parse(proof.observedAt)))
        throw new Error("WAIT_FRESH_RISK_PROOF");
      const controls = await riskManager.getRiskControls(user);
      const risk = approveRisk(controls, { ...proof, brokerSymbol: p.brokerSymbol,
        equity: Math.min(state.cash ?? 5000, proof.equity), riskAmount: Math.max(proof.riskAmount, p.riskAmount) });
       await db.insert(events).values(auditEvent(row, "RISK_ASSESSMENT",
         { signalKey: signal.key, sized, proof, controls, result: risk }, signal.key));
      if (!risk.allowed) { signalReport.status = "RISK_BLOCK"; signalReport.reason = risk.reasons.join("; "); continue; }
      // Preflight is a potentially slow read; never use it to refresh the original tick.
      if (Date.now() - m.quote.at > 10000 || Date.now() - signal.signalAt > 90000) throw new Error("SIGNAL_OR_QUOTE_EXPIRED");
      state.position = p;
      delete state.openProfit;
      state.phase = row.mode === "DEMO" ? "RECONCILING" : "POSITION_OPEN";
      state.reason = row.mode === "DEMO" ? "Intento DEMO registrato; verifica nativa dedicata." : "Posizione PAPER ANDREA10; nessun ordine broker.";
      signalReport.status = row.mode === "DEMO" ? "SUBMITTING" : "SIMULATED_ENTRY";
      const committed = await commit(row, lease, state, p);
      if (committed && row.mode === "DEMO") await submitDemo(row, p);
      if (!committed) {
        delete state.position;
        state.phase = "WAIT_NEXT_SIGNAL"; state.reason = "Segnale già consumato o controllo modificato; nessun duplicato.";
        await commit(row, lease, state);
      }
      return;
      } catch (error) {
        const reason = error instanceof Error ? error.message : "WAIT_DATA";
        await db.insert(events).values(auditEvent(row, "ANOMALY",
          { symbol, reason, recovery: "RETRY_FRESH_DATA_NO_ORDER_REPLAY" }));
        state.signals = state.signals.filter(s => s.symbol !== symbol);
        state.signals.push({ symbol, status: "WAIT_DATA", reason });
        if (state.position) throw error;
      }
    }
    state.phase = row.mode === "OFF" ? "OFF" : state.signals.some(s => s.status === "WAIT_DATA") ? "WAIT_DATA" : "WAIT_SIGNAL";
    state.reason = "Scanner H1: nessun ingresso idoneo; attese e motivi sono distinti per strumento.";
    await commit(row, lease, state);
  } catch (error) {
    state.phase = "WAIT_DATA";
    state.reason = error instanceof Error ? error.message : "WAIT_DATA";
    await db.insert(events).values(auditEvent(row, "ANOMALY",
      { reason: state.reason, positionRetained: Boolean(state.position), recovery: "RECONCILE_BEFORE_NEW_ENTRY" },
      state.position?.id));
    // Retain the existing position; disconnected never means closed.
    await commit(row, lease, state);
    await db.update(runs).set({ nextCycleAt: new Date(Date.now() + 15000) })
      .where(and(eq(runs.userId, user), isNull(runs.leaseOwner)));
  }
}

async function reconcile(row: Row, state: State, lease: string) {
  const native = nativeStateSchema.parse(await transport.request(row.deviceId, "andrea10/state", 10000));
  if (native.accountId !== row.accountId || native.environment !== "DEMO" ||
    !Number.isFinite(Date.parse(native.observedAt)) || Math.abs(Date.now() - Date.parse(native.observedAt)) > 15000)
    throw new Error("WAIT_DEDICATED_RECONCILIATION");
  if (!state.position) {
    if (native.positions.length || native.orders.length) throw new Error("ANDREA10_UNTRACKED_EXPOSURE; riconciliazione manuale richiesta.");
    state.phase = row.mode === "OFF" ? "OFF" : "WAIT_SIGNAL"; return;
  }
  const p = state.position, requestId = intentFor(row, p).requestId;
  const result = reconcileIntent(requestId, p.brokerSymbol, p.volume, native);
  if (result.status === "OPEN") {
    const desired = result.entry + (p.side === "BUY" ? 1 : -1) * Math.abs(result.entry - result.stop);
    if (Math.abs(result.target - desired) > 1e-8) {
      const protection: Andrea10Intent = { ...intentFor(row, { ...p, entry: result.entry, stop: result.stop, target: desired }),
        action: "protect", positionId: result.positionId,
        requestId: digest([requestId, "REANCHOR_1R", result.positionId, result.entry, result.stop]) };
      await db.insert(events).values(auditEvent(row, "PROTECTION_INTENT", { intent: protection },
        p.id, protection.requestId)).onConflictDoNothing();
      const receipt = await transport.request(row.deviceId, `andrea10/execute?intent=${encodeIntent(protection)}`, 10000, "ANDREA10");
      await db.insert(events).values(auditEvent(row, "ORDER_RECEIPT", { intent: protection, receipt }, p.id));
      // Only a later native state proves the protective update was applied.
      throw new Error("WAIT_NATIVE_1R_PROTECTION_CONFIRMATION");
    }
  }
  await db.transaction(async tx => {
    const [current] = await tx.select().from(runs).where(eq(runs.userId, row.userId)).for("update");
    if (current?.leaseOwner !== lease) throw new Error("ANDREA10_CONTROL_CHANGED");
    await tx.insert(events).values(auditEvent(row, "NATIVE_RECONCILIATION",
      { result, native }, p.id, digest([p.id, result, native.positions, native.orders, native.deals])))
      .onConflictDoNothing();
    if (result.status === "CLOSED") {
      await tx.update(trades).set({ status: "CLOSED", closedAt: new Date(result.closedAt),
        detail: { ...p, ...result } }).where(and(eq(trades.id, p.id), eq(trades.userId, row.userId)));
      delete state.position;
      state.phase = row.mode === "OFF" ? "OFF" : "WAIT_NEXT_SIGNAL";
      state.reason = "Chiusura DEMO attestata da volumi e deal nativi, con commissioni, swap e fee.";
    } else {
      await tx.update(trades).set({ status: result.status, detail: { ...p, ...result } })
        .where(and(eq(trades.id, p.id), eq(trades.userId, row.userId)));
      if (result.status === "OPEN") {
        state.position = { ...p, entry: result.entry, stop: result.stop, target: result.target };
        state.phase = "POSITION_OPEN"; state.reason = "Posizione DEMO riconciliata; stop e target nativi.";
      } else {
        state.phase = "RECONCILING"; state.reason = "Esito non ancora attestato: nessun reinvio dell'ordine.";
      }
    }
  });
}

/** The durable SUBMITTING ledger precedes the network side effect. No retry on timeout.
 * Row locking serializes a simultaneous OFF request with this one dispatch.
 */
async function submitDemo(row: Row, p: Position) {
  if (paperOnly || !ANDREA10_DEMO_EXPERIMENT_APPROVED) return;
  await db.transaction(async tx => {
    const [current] = await tx.select().from(runs).where(eq(runs.userId, row.userId)).for("update");
    const [selected] = await tx.select().from(selections).where(eq(selections.userId, row.userId));
    if (!current) return;
    if (current.mode !== "DEMO" || current.deviceId !== row.deviceId ||
      current.accountId !== row.accountId || selected?.deviceId !== row.deviceId || Date.now() - p.lastQuoteAt > 10000) {
      await tx.update(trades).set({ status: "NOT_SENT", detail: { ...p, reason: "CONTROL_CHANGED_OR_QUOTE_EXPIRED_BEFORE_DISPATCH" } })
        .where(eq(trades.id, p.id));
      await tx.insert(events).values(auditEvent(row, "ORDER_NOT_SENT",
        { reason: "CONTROL_CHANGED_OR_QUOTE_EXPIRED_BEFORE_DISPATCH" }, p.id));
      const stopped = stateOf(current);
      delete stopped.position;
      stopped.phase = current.mode === "OFF" ? "OFF" : "WAIT_NEXT_SIGNAL";
      stopped.reason = "Invio non eseguito: controllo modificato o prezzo scaduto.";
      await tx.update(runs).set({ state: stopped }).where(eq(runs.userId, row.userId));
      return;
    }
    const intent = intentFor(row, p, await riskManager.getRiskControls(row.userId));
    try {
      const receipt = await transport.request(row.deviceId, `andrea10/execute?intent=${encodeIntent(intent)}`, 10000, "ANDREA10");
      await tx.insert(events).values(auditEvent(row, "ORDER_RECEIPT", { intent, receipt }, p.id));
      const rejection = z.object({ outcome: z.literal("NOT_SENT"), reason: z.string() }).safeParse(receipt);
      if (rejection.success) {
        await tx.update(trades).set({ status: "NOT_SENT", detail: { ...p, receipt } }).where(eq(trades.id, p.id));
        const updated = stateOf(current);
        delete updated.position;
        updated.phase = "WAIT_NEXT_SIGNAL"; updated.reason = rejection.data.reason;
        await tx.update(runs).set({ state: updated }).where(eq(runs.userId, row.userId));
        return;
      }
      // A receipt alone does not manufacture a position or realized P&L.
      await tx.update(trades).set({ status: "UNCERTAIN", detail: { ...p, receipt } })
        .where(and(eq(trades.id, p.id), eq(trades.userId, row.userId)));
    } catch (error) {
      await tx.insert(events).values(auditEvent(row, "TRANSPORT_UNCERTAIN", {
        reason: error instanceof Error ? error.message : "UNKNOWN", retryOrder: false }, p.id));
      await tx.update(trades).set({ status: "UNCERTAIN", detail: { ...p,
        transportReason: error instanceof Error ? error.message : "UNKNOWN" } })
        .where(and(eq(trades.id, p.id), eq(trades.userId, row.userId)));
    }
  });
}

let started = false;
function startScheduler() {
  if (started) return;
  started = true;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const active = await db.select({ userId: runs.userId }).from(runs)
        .where(or(sql`${runs.mode} <> 'OFF'`, sql`${runs.state}->'position' IS NOT NULL`));
      for (const row of active) await cycle(row.userId);
    } catch (error) { logger.warn({ err: error }, "ANDREA10 scheduler waiting; other bots unaffected"); }
    finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, 5000);
  timer.unref();
}
return { report, control, cycle, startScheduler };
}

const brokerService = createAndrea10Service(andrea10RunsTable, andrea10TradesTable);
export const paperService = createAndrea10Service(andrea10PaperRunsTable, andrea10PaperTradesTable, true);
export const { report, control, cycle } = brokerService;
export function startAndrea10Scheduler() {
  brokerService.startScheduler();
  paperService.startScheduler();
}
