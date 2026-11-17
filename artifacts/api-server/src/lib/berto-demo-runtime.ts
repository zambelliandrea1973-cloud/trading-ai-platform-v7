import { createHash, randomUUID } from "node:crypto";
import { and, eq, or, isNull, lt, sql } from "drizzle-orm";
import { db, bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders } from "@workspace/db";
import { Mt5BridgeAdapter } from "./broker/mt5-bridge-adapter";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { resolveOwnerExecutionDevice } from "./broker/execution-device";
import { Mt5OutboundService } from "./broker/outbound-store";
import { bertoReadRecovery, bertoReadFailureEndpoint, bertoReadFailureKind } from "./berto-transport-recovery";
import { Mt5HealthError } from "./broker/mt5-health-diagnostic";
import { deferBertoEntryRead } from "./berto-native-wait";
import { projectBertoPositionEvidence } from "./berto-native-account";
import { encodeBertoCommand, type BertoCommand } from "./broker/berto-command";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { BERTO_QUOTE_RETRY_SECONDS, BertoStaleQuoteError, createBertoQuoteRecovery,
  bertoLastClosedCandleAt, hasBertoExecutionExposure, type NativeExecutableQuote } from "./berto-quote-recovery";
import { hasStrategyEntitlement } from "./strategyEntitlements";
import { logger } from "./logger";
import { BertoExpectedWait, cycleStatePatch } from "./berto-demo-review";
import { failedBotData, verifiedBotData } from "./bot-data-health";
import { archiveComparisonPeriods, type ComparisonBook } from "./berto-comparison-history";
import { qualifyAccountCashFlows, mergeAccountCashFlows } from "./berto-account-cash-flows";
import { getBertoSettings } from "./bertoSettingsStore";
import { createConfiguredGuideQqqSource } from "./qqqPreviousDailySource";
import { resolveNyseSessions } from "./nyseCalendar";
import { derivePreviousSession } from "./strategyDemoCycle";
import { BERTO_RULES, createBertoDailyPlan, evaluateFirstTouch, updateBertoTrailingStop,
  type BertoDailyPlan, type BertoLevelState } from "./bertoGoldenSetup";
import { BERTO_DAX_DEMO_ID, BERTO_MAIN_ID, bertoDemoProfilesMayShareAccount, bertoProfile, bertoProfileSettings, bertoStatePath, type BertoProfileId } from "./berto-profiles";
import { runBertoDaxDemoCycle } from "./berto-dax-demo-runtime";

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const transport = new Mt5OutboundService(mt5OutboundStore);
const qqqSource = createConfiguredGuideQqqSource(async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: "error" });
  if (!response.ok) throw new Error("QQQ provider unavailable.");
  return response.json();
});
type NativeItem = Record<string, number | string>;
export type NativeBertoState = {
  strategyId?: BertoProfileId;
  normalizedSymbol?: string;
  accountCashFlows?: unknown;
  accountId: string; environment: string; observedAt: string; executionAvailable: boolean;
  brokerSymbol: string; balance: number; freeMargin: number; currency: string;
  quote: NativeExecutableQuote;
  equity?: number;
  marketOccupancy?: { orders: number; positions: number };
  contract: { minimumLot: number; maximumLot: number; lotStep: number; pointValuePerLot: number;
    tickSize?: number; digits?: number };
   orders: NativeItem[]; positions: NativeItem[]; deals: NativeItem[]; historyOrders: NativeItem[];
};
type Book = ComparisonBook & { date?: string; plan?: BertoDailyPlan; levels?: BertoLevelState[]; lastCandle?: string;
  phase?: string; message?: string; settingsHash?: string; initialBalance?: number; currency?: string };
type Run = typeof runs.$inferSelect;
const nyDate = (at: Date) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
}).format(at);
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

export function canManuallyRetryWaitData(input: {
  phase: string;
  leaseOwner?: string | null;
  leaseUntil?: Date | null;
  nativeOrders: number;
  nativePositions: number;
  unresolvedOrders?: boolean;
  now: Date;
}): boolean {
  const activeLease = !!input.leaseOwner && !!input.leaseUntil && input.leaseUntil > input.now;
  return input.phase === "WAIT_DATA" && !activeLease && !input.unresolvedOrders &&
    input.nativeOrders === 0 && input.nativePositions === 0;
}

export function validateNativeBertoState(value: unknown, accountId: string, now: Date,
  strategyId: BertoProfileId = BERTO_MAIN_ID): NativeBertoState {
  const data = value as NativeBertoState;
  if (!data || data.accountId !== accountId || data.environment !== "DEMO" ||
    (strategyId !== BERTO_MAIN_ID ? data.strategyId !== strategyId :
      data.strategyId !== undefined && data.strategyId !== BERTO_MAIN_ID) ||
    !data.executionAvailable || !data.brokerSymbol || !Number.isFinite(data.balance) || data.balance < 0 ||
    !positive(data.quote?.bid) || !positive(data.quote?.ask) || data.quote.ask < data.quote.bid ||
    !Number.isFinite(Date.parse(data.observedAt)) ||
    Math.abs(now.getTime() - Date.parse(data.observedAt)) > 15_000 ||
    !Array.isArray(data.orders) || !Array.isArray(data.positions) || !Array.isArray(data.deals) ||
    !Array.isArray(data.historyOrders)) {
    throw new Error("Bridge DEMO non pronto: verificare aggiornamento, avvio DEMO e conto associato.");
  }
  if (strategyId === BERTO_DAX_DEMO_ID &&
    (data.normalizedSymbol !== "DAX" || !data.marketOccupancy ||
      !Number.isSafeInteger(data.marketOccupancy.orders) || data.marketOccupancy.orders < 0 ||
      !Number.isSafeInteger(data.marketOccupancy.positions) || data.marketOccupancy.positions < 0 ||
       !positive(data.contract?.tickSize) || !Number.isSafeInteger(data.contract?.digits) ||
       !positive(data.equity))) {
    throw new Error("Bridge BERTO 3 non pronto: mappatura DAX o contratto MT5 non verificati.");
  }
  return data;
}

export async function safeBertoSibling(
  userId: string,
  strategyId: BertoProfileId,
  deviceId: string,
  accountId: string,
  brokerSymbol: string,
  peer: Run,
): Promise<boolean> {
  const allowedPair = (strategyId === BERTO_MAIN_ID && peer.strategyId === BERTO_DAX_DEMO_ID) ||
    (strategyId === BERTO_DAX_DEMO_ID && peer.strategyId === BERTO_MAIN_ID);
  if (!allowedPair || peer.deviceId !== deviceId || peer.accountId !== accountId) return false;
  const peerId = peer.strategyId as BertoProfileId;
  const peerState = validateNativeBertoState(
    await transport.request(peer.deviceId, bertoStatePath(peerId), 10_000),
    accountId, new Date(), peerId,
  );
  return peer.userId === userId && bertoDemoProfilesMayShareAccount(
    { strategyId, deviceId, accountId, brokerSymbol },
    { strategyId: peerId, deviceId: peer.deviceId, accountId: peer.accountId, brokerSymbol: peerState.brokerSymbol },
  );
}

export function bertoVolume(balance: number, stop: number, risk: number, fixed: number,
  cap: number, contract: NativeBertoState["contract"]): number {
  if (![balance, stop, cap, contract.minimumLot, contract.maximumLot, contract.lotStep,
    contract.pointValuePerLot].every(positive)) throw new Error("Contratto monetario nativo non verificato.");
  if (!Number.isFinite(risk) || risk < 0 || (risk === 0 && !positive(fixed))) throw new Error("Dimensionamento non valido.");
  const raw = risk > 0 ? balance * risk / 100 / (stop * contract.pointValuePerLot) : fixed;
  const lots = Math.floor((Math.min(raw, cap, contract.maximumLot) + 1e-10) / contract.lotStep) * contract.lotStep;
  if (lots < contract.minimumLot) throw new Error("Il rischio configurato non consente il lotto minimo Axi.");
  return Number(lots.toFixed(8));
}

export function sessionExitUtc(nyseExit: string, now: Date): string {
  const rome = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  // Rome is UTC+1/+2. Resolve by checking the event's local time, not today's NY offset.
  for (const hour of [19, 20]) {
    const candidate = `${rome}T${hour}:55:00.000Z`;
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Rome",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(candidate));
    if (clock === "21:55") return new Date(Math.min(Date.parse(candidate), Date.parse(nyseExit))).toISOString();
  }
  throw new Error("Chiusura italiana non risolta.");
}

function adapter(deviceId: string) {
  return new Mt5BridgeAdapter({ env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: deviceId },
    outboundTransport: transport });
}

export async function startBertoDemo(userId: string, strategyId: BertoProfileId = BERTO_MAIN_ID) {
  const profile = bertoProfile(strategyId);
  const [binding] = profile.guideStandard ? await db.select().from(runs).where(and(eq(runs.userId, userId),
    eq(runs.strategyId, strategyId))) : [];
  const device = profile.guideStandard ? binding && await mt5OutboundStore.getDevice(binding.deviceId)
    : await resolveOwnerExecutionDevice(userId);
  const ownedDevice = device && await mt5OutboundStore.getDevice(device.deviceId);
  if (device && (!ownedDevice || ownedDevice.clerkUserId !== userId || ownedDevice.status !== "paired")) {
    throw new Error("Il PC associato alla variante non è più autorizzato.");
  }
  if (!device) throw new Error("Scegli il PC operativo in Preferenze: nessun passaggio automatico tra dispositivi.");
  const account = await adapter(device.deviceId).getAccountSnapshot();
  if (account.accountEnvironment !== "DEMO" || account.accountIdentityVerified !== true ||
    account.terminalType !== "MT5" || !account.externalAccountId || !/^\d{1,20}$/.test(account.externalAccountId)) {
    throw new Error("Il conto attivo non è verificato come MT5 DEMO.");
  }
  if (binding && binding.accountId !== account.externalAccountId) {
    throw new Error("Il conto sul PC della variante è cambiato: verificare nuovamente l'associazione.");
  }
  const nativeState = validateNativeBertoState(await transport.request(device.deviceId,
    bertoStatePath(strategyId), 10_000), account.externalAccountId, new Date(), strategyId);
  if (strategyId === BERTO_DAX_DEMO_ID &&
    (nativeState.marketOccupancy!.orders !== 0 || nativeState.marketOccupancy!.positions !== 0)) {
    throw new Error("BERTO 3 non avviato: il simbolo DAX ha già ordini o posizioni aperti.");
  }
  const accountId = account.externalAccountId;
  await db.transaction(async tx => {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), 868450)`);
    const currentDevice = await resolveOwnerExecutionDevice(userId);
    if (!profile.guideStandard && currentDevice?.deviceId !== device.deviceId) {
      throw new Error("Il PC operativo è cambiato durante la verifica: riprova l'avvio DEMO.");
    }
  const settings = bertoProfileSettings(strategyId, profile.guideStandard
    ? undefined : await getBertoSettings(userId));
  const [existing] = await tx.select().from(runs).where(and(eq(runs.userId, userId), eq(runs.strategyId, strategyId)));
  if (profile.guideStandard && (!existing || existing.deviceId !== device.deviceId || existing.accountId !== accountId)) {
    throw new Error("Associazione della variante cambiata durante l'avvio.");
  }
  const existingPhase = (existing?.state as Book | undefined)?.phase ?? "";
  if (existing?.enabled) {
    if (existingPhase !== "WAIT_DATA") return;
    if (existing.deviceId !== device.deviceId || existing.accountId !== accountId) {
      throw new Error("Il PC o il conto DEMO di BERTO è cambiato: verifica l'associazione prima di riprovare.");
    }
    const activeOrders = await tx.select().from(orders).where(and(eq(orders.userId, userId),
      eq(orders.strategyId, strategyId),
      sql`${orders.status} NOT IN ('CLOSED','REJECTED','CANCELLED','EXPIRED')`)).limit(1);
    const retryable = canManuallyRetryWaitData({
      phase: existingPhase, leaseOwner: existing.leaseOwner, leaseUntil: existing.leaseUntil,
      nativeOrders: nativeState.orders.length, nativePositions: nativeState.positions.length,
      unresolvedOrders: activeOrders.length > 0, now: new Date(),
    });
    if (!retryable) {
      throw new Error("Riattivazione bloccata: attendere la fine del ciclo o riconciliare ordini e posizioni DEMO.");
    }
    const released = await tx.update(runs).set({ leaseOwner: null, leaseUntil: null })
      .where(and(eq(runs.userId, userId), eq(runs.strategyId, strategyId), eq(runs.enabled, true),
        sql`${runs.state}->>'phase' = 'WAIT_DATA'`,
        or(isNull(runs.leaseOwner), lt(runs.leaseUntil, new Date())))).returning();
    if (!released.length) throw new Error("Il controllo è partito nel frattempo. Attendi qualche secondo e aggiorna lo stato.");
    return;
  }
  const recoveryStart = !!existing && canManuallyRetryWaitData({
    phase: existingPhase, leaseOwner: existing.leaseOwner, leaseUntil: existing.leaseUntil,
    nativeOrders: nativeState.orders.length, nativePositions: nativeState.positions.length, now: new Date(),
  });
  const startablePhase = ["PAUSED", "READY_DEMO"].includes(existingPhase) || recoveryStart;
  if (existing && (!startablePhase || existing.leaseOwner && existing.leaseUntil && existing.leaseUntil > new Date())) {
    throw new Error("Attendere il completamento della pausa e della riconciliazione broker.");
  }
  const active = await tx.select().from(orders).where(and(eq(orders.userId, userId),
    eq(orders.strategyId, strategyId),
    sql`${orders.status} NOT IN ('CLOSED','REJECTED','CANCELLED','EXPIRED')`));
  if (active.length) throw new Error("Prima di riavviare occorre riconciliare o chiudere le operazioni precedenti.");
  const siblings = await tx.select().from(runs).where(and(eq(runs.userId, userId), eq(runs.accountId, accountId)));
  for (const sibling of siblings.filter(r => r.strategyId !== strategyId)) {
    if (!await safeBertoSibling(userId, strategyId, device.deviceId, accountId, nativeState.brokerSymbol, sibling)) {
      if (sibling.enabled || !["PAUSED", "READY_DEMO"].includes((sibling.state as Book).phase ?? "")) {
        throw new Error("Un'altra strategia BERTO usa questo conto. Solo BERTO 1 e BERTO 3 possono condividere il conto verificato su simboli distinti.");
      }
      throw new Error("Un'altra strategia BERTO è associata a questo conto: la condivisione è consentita solo tra BERTO 1 e BERTO 3 sullo stesso PC e su simboli diversi.");
    }
  }
  const siblingOrders = await tx.select().from(orders).where(and(eq(orders.userId, userId),
    eq(orders.accountId, accountId), sql`${orders.strategyId} <> ${strategyId}`,
    sql`${orders.status} NOT IN ('CLOSED','REJECTED','CANCELLED','EXPIRED')`));
  for (const siblingOrder of siblingOrders) {
    const peer = siblings.find(r => r.strategyId === siblingOrder.strategyId);
    if (!peer || !await safeBertoSibling(userId, strategyId, device.deviceId, accountId, nativeState.brokerSymbol, peer)) {
      throw new Error("Il conto contiene operazioni irrisolte di una strategia non compatibile.");
    }
  }
  const deviceRuns = await tx.select().from(runs).where(and(eq(runs.userId, userId), eq(runs.deviceId, device.deviceId)));
  for (const sibling of deviceRuns.filter(r => r.strategyId !== strategyId)) {
    if (!await safeBertoSibling(userId, strategyId, device.deviceId, accountId, nativeState.brokerSymbol, sibling) &&
      (sibling.enabled || !["PAUSED", "READY_DEMO"].includes((sibling.state as Book).phase ?? ""))) {
      throw new Error("Il bridge di questo PC è già usato da un'altra strategia. Solo BERTO 1 e BERTO 3 possono condividere il PC e il conto DEMO.");
    }
  }
  const activatedAt = new Date();
  const nextState = { phase: "WAIT_DATA", message: "DEMO autorizzato; attendo dati e setup verificati.",
    settingsHash: digest({ rules: BERTO_RULES, settings }), initialBalance: account.balance, currency: account.currency,
    riskPercent: settings.riskPercent, periodStartedVerified: true,
    comparisonPeriods: archiveComparisonPeriods(existing) };
  await tx.insert(runs).values({ userId, strategyId, deviceId: device.deviceId, accountId,
    enabled: true, activatedAt, state: nextState })
    .onConflictDoUpdate({ target: [runs.userId, runs.strategyId], set: { enabled: true, deviceId: device.deviceId,
      accountId, activatedAt, state: nextState, error: null, leaseUntil: null, leaseOwner: null } });
  });
}

export async function stopBertoDemo(userId: string, strategyId: BertoProfileId = BERTO_MAIN_ID) {
  bertoProfile(strategyId);
  // Never clear the book/lease: the current or next fenced worker must cancel
  // pending orders and obtain actual broker closure before declaring PAUSED.
  await db.update(runs).set({ enabled: false,
    state: sql`${runs.state} || '{"phase":"PAUSING","message":"Pausa richiesta: attendo cancellazioni e chiusure confermate dal broker."}'::jsonb`,
  }).where(and(eq(runs.userId, userId), eq(runs.strategyId, strategyId)));
}

async function send(run: Run, intent: BertoCommand, lease: string) {
  const [fenced] = await db.select().from(runs).where(and(eq(runs.userId, run.userId),
    eq(runs.strategyId, run.strategyId),
    eq(runs.leaseOwner, lease), sql`${runs.leaseUntil} > now()`));
  if (!fenced || (intent.action === "place" && !fenced.enabled)) throw new Error("Autorizzazione o esclusività del ciclo scaduta.");
  const owner = await mt5OutboundStore.getDevice(run.deviceId);
  if (!owner || owner.clerkUserId !== run.userId || owner.status !== "paired") throw new Error("Associazione del dispositivo non valida.");
  return await transport.request(run.deviceId, encodeBertoCommand(intent), 10_000, true) as
    { status: string; requestId: string; accountId: string; orderId?: string };
}

async function reconcile(run: Run, native: NativeBertoState) {
  const rows = await db.select().from(orders).where(and(eq(orders.userId, run.userId),
    eq(orders.strategyId, run.strategyId), eq(orders.accountId, run.accountId)));
  for (const row of rows) {
    const comment = `${bertoProfile(run.strategyId).commentPrefix}${row.id.slice(0, 24)}`;
    const pending = native.orders.find(o => o.comment === comment);
    const opening = native.deals.find(d => (String(d.order) === row.brokerOrderId || d.comment === comment) && Number(d.entry) === 0);
    const positionId = row.positionId ?? (opening ? String(opening.position_id) : undefined);
    const position = native.positions.find(p => p.comment === comment || String(p.identifier) === positionId);
    const saved = Array.isArray(row.fills) ? row.fills as NativeItem[] : [];
    const merged = new Map(saved.map(d => [String(d.ticket), d]));
    if (positionId) for (const deal of native.deals.filter(d => String(d.position_id) === positionId)) merged.set(String(deal.ticket), deal);
    const fills = [...merged.values()].sort((a, b) => Number(a.time) - Number(b.time));
    const exits = fills.filter(d => [1, 2, 3].includes(Number(d.entry)));
    const history = native.historyOrders.find(o => o.comment === comment || String(o.ticket) === row.brokerOrderId);
    const terminalStatus = Number(history?.state) === 2 ? "CANCELLED" : Number(history?.state) === 6 ? "EXPIRED" :
      Number(history?.state) === 5 ? "REJECTED" : undefined;
    const status = position ? "OPEN" : pending ? "PENDING" : exits.length ? "CLOSED" : terminalStatus ?? row.status;
    await db.update(orders).set({ status, positionId: positionId ?? (position ? String(position.identifier) : null),
      ...(pending ? { brokerOrderId: String(pending.ticket) } :
        opening ? { brokerOrderId: String(opening.order) } : history ? { brokerOrderId: String(history.ticket) } : {}), fills, updatedAt: new Date() })
      .where(and(eq(orders.id, row.id), eq(orders.userId, run.userId), eq(orders.strategyId, run.strategyId)));
  }
}

export async function runBertoCycle(run: Run, lease: string) {
  if (run.strategyId === BERTO_DAX_DEMO_ID) return runBertoDaxDemoCycle(run, lease);
  const profile = bertoProfile(run.strategyId);
  const now = new Date();
  const owner = await mt5OutboundStore.getDevice(run.deviceId);
  if (!owner || owner.clerkUserId !== run.userId || owner.status !== "paired") throw new Error("Dispositivo non più associato.");
  // Check the configured entry session before any terminal/provider request.
  // The durable ledger is written before dispatch: pending or uncertain effects
  // must always continue through native reconciliation, even outside the window.
  if (await deferBertoEntryRead({ strategyId: profile.id, enabled: run.enabled, now }, {
    hasExposure: async () => {
      const unresolved = await db.select({ id: orders.id }).from(orders).where(and(
        eq(orders.userId, run.userId), eq(orders.strategyId, profile.id),
        sql`${orders.status} IN ('SUBMITTING','UNCERTAIN','PENDING','OPEN')`,
      )).limit(1);
      return unresolved.length > 0;
    },
    park: async deferral => {
      await db.update(runs).set({
        state: sql`${runs.state} || ${JSON.stringify({ phase: "WAIT_SESSION", message: deferral.reason })}::jsonb`,
        error: null, leaseOwner: null, leaseUntil: deferral.wakeAt,
      }).where(and(eq(runs.userId, run.userId), eq(runs.strategyId, profile.id), eq(runs.leaseOwner, lease)));
    },
  })) return;
  const readNative = async () => {
    const snapshot = validateNativeBertoState(await transport.request(run.deviceId, bertoStatePath(profile.id), 10_000),
      run.accountId, new Date(), profile.id);
    // Financial evidence survives later quote/calendar/protection failures.
    // Every quote recovery read also updates its matching coverage window.
    // It is never used as permission to change strategy capital or risk.
    const cashFlows = qualifyAccountCashFlows(snapshot.accountCashFlows, run.accountId, snapshot.currency, snapshot.observedAt);
    const metricsPatch = {
      nativeReadObservedAt: snapshot.observedAt,
      nativePositionMetrics: projectBertoPositionEvidence(snapshot),
      ...(cashFlows ? { accountCashFlows: mergeAccountCashFlows((run.state as Book).accountCashFlows, cashFlows) } : {}),
    };
    await db.update(runs).set({ state: sql`${runs.state} || ${JSON.stringify(metricsPatch)}::jsonb` })
      .where(and(eq(runs.userId, run.userId), eq(runs.strategyId, profile.id),
        eq(runs.leaseOwner, lease), sql`${runs.leaseUntil} > now()`));
    run = { ...run, state: { ...(run.state as Book), ...metricsPatch } };
    return snapshot;
  };
  let native = await readNative();
  const requireFreshQuote = createBertoQuoteRecovery({ read: readNative });
  await reconcile(run, native);
  // Levels and the candle cursor are one checkpoint. Work on a detached copy:
  // any read/protection/quote failure must leave the scheduler's error path
  // with the last fully persisted book, not partially advanced candles.
  // Broker effects remain in the separate order ledger and are reconciled
  // before reconstruction; cloning must never authorize resubmission.
  let book = structuredClone(run.state ?? {}) as Book;
  const settings = bertoProfileSettings(profile.id, profile.guideStandard
    ? undefined : await getBertoSettings(run.userId));
  const settingsHash = digest({ rules: BERTO_RULES, settings });
  const calendar = resolveNyseSessions(nyDate(now));
  const exitAt = calendar.state === "READY" ? profile.guideStandard ? calendar.current.forcedExitAt!
    : sessionExitUtc(calendar.current.forcedExitAt!, now) : now.toISOString();
  const [fresh] = await db.select().from(runs).where(and(eq(runs.userId, run.userId),
    eq(runs.strategyId, profile.id), eq(runs.leaseOwner, lease)));
  if (!fresh || !fresh.leaseUntil || fresh.leaseUntil <= new Date()) return;
  const closing = !fresh.enabled || now.getTime() >= Date.parse(exitAt) || settingsHash !== book.settingsHash ||
    !await hasStrategyEntitlement(run.userId, "BERTO_GOLDEN_SETUP");
  const makeIntent = (action: BertoCommand["action"], ticket: string, extra: Partial<BertoCommand> = {}): BertoCommand => ({
    ...(profile.guideStandard ? { strategyId: profile.id as "BERTO_VARIANT_2" } : {}),
     action, ticket, requestId: digest([run.accountId, action, ticket, extra,
       action === "close" ? native.positions.find(p => String(p.ticket) === ticket)?.volume : null]),
    accountId: run.accountId, brokerSymbol: native.brokerSymbol, settingsHash,
    expiresAt: new Date(Date.now() + 15_000).toISOString(), ...extra,
  });
  if (closing) {
    for (const pending of native.orders) {
      const receipt = await send(run, makeIntent("cancel", String(pending.ticket)), lease);
      if (receipt.status !== "CONFIRMED") throw new Error("Cancellazione broker non confermata.");
    }
    for (const position of native.positions) {
      const receipt = await send(run, makeIntent("close", String(position.ticket)), lease);
      if (receipt.status !== "CONFIRMED") throw new Error("Chiusura broker non confermata.");
    }
    const unresolved = await db.select().from(orders).where(and(eq(orders.userId, run.userId),
      eq(orders.strategyId, profile.id),
      sql`${orders.status} IN ('SUBMITTING','UNCERTAIN','PENDING','OPEN')`)).limit(1);
    book = { ...book, phase: native.orders.length || native.positions.length ? "PAUSING" :
      unresolved.length ? "RECONCILING" : fresh.enabled ? "WAIT_SESSION" : "PAUSED",
      message: "Nessuna nuova entrata; gli esiti vengono riconciliati con il broker." };
  } else {
    if (calendar.state !== "READY") throw new Error(calendar.reason);
    const current = calendar.current, previous = calendar.previous;
    if (now.getTime() < Date.parse(current.openAt!)) {
      throw new BertoExpectedWait("WAIT_SESSION", "In attesa dell'apertura NYSE.");
    }
    const wallLastClosed = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000).toISOString();
    if (wallLastClosed < current.openAt!) {
      throw new BertoExpectedWait("WAIT_FIRST_CANDLE", "In attesa della prima candela M1 chiusa.");
    }
    const refreshed = await requireFreshQuote(native);
    if (refreshed !== native) await reconcile(run, refreshed);
    native = refreshed;
    const lastClosed = bertoLastClosedCandleAt(native.quote, Date.now());
    if (lastClosed < current.openAt!) {
      throw new BertoExpectedWait("WAIT_FIRST_CANDLE", "In attesa della prima candela M1 chiusa anche sul terminale MT5.");
    }
    const broker = adapter(run.deviceId);
    const bars = await broker.getNativeCandles({ accountId: run.accountId, symbol: "US500", timeframe: "M1",
      from: current.openAt!, to: lastClosed });
    if (!bars.length || bars[0]!.timestamp !== current.openAt || bars[bars.length - 1]!.timestamp !== lastClosed ||
      bars.some((bar, index) => index > 0 && Date.parse(bar.timestamp) - Date.parse(bars[index - 1]!.timestamp) !== 60_000)) {
      throw new Error("Sessione M1 corrente incompleta: nessuna nuova entrata autorizzata.");
    }
    if (book.date !== current.date || !book.plan) {
      const priorBars = await broker.getNativeCandles({ accountId: run.accountId, symbol: "US500", timeframe: "M1",
        from: previous.openAt!, to: new Date(Date.parse(previous.closeAt!) - 60_000).toISOString() });
      const prior = derivePreviousSession(priorBars, previous.openAt!,
        new Date(Date.parse(previous.closeAt!) - 60_000).toISOString(), previous.date, previous.kind as "REGULAR" | "HALF_DAY");
      if (!prior.value) throw new Error(prior.reason ?? "Sessione precedente incompleta.");
      const qqq = await qqqSource.getPreviousDaily({ sessionDate: current.date, previousSessionDate: previous.date,
        sessionKind: current.kind as "REGULAR" | "HALF_DAY", previousSessionKind: previous.kind as "REGULAR" | "HALF_DAY",
        dataSource: settings.dataSource, now });
      if (qqq.state !== "READY") throw new Error(qqq.reason);
      const opening = bars.find(b => b.timestamp === current.openAt);
      if (!opening) throw new Error("La candela M1 di apertura non è ancora chiusa e verificata.");
      const plan = createBertoDailyPlan(qqq.data.candle, opening.open, {
        previousSession: prior.value, sessionKind: current.kind, settings });
      book = { ...book, date: current.date, plan, levels: plan.levels.map(level => ({ price: level.price, state: "ARMED" })),
        lastCandle: undefined };
    }
    const plan = book.plan!;
    if (!plan.active || plan.direction === "NONE") {
      book = { ...book, phase: "MONITORING", message: plan.suspensionReason ?? "Nessun setup valido." };
    } else {
      let levels = book.levels!;
      const rows = await db.select().from(orders).where(and(eq(orders.userId, run.userId), eq(orders.strategyId, profile.id),
        eq(orders.accountId, run.accountId)));
      for (let i = 0; i < bars.length; i++) {
        const bar = bars[i]!;
        if (bar.timestamp < current.openAt! || (book.lastCandle && bar.timestamp <= book.lastCandle)) continue;
        if (Date.parse(bar.timestamp) + 60_000 > Date.now()) break;
        levels = levels.map(level => {
          const next = evaluateFirstTouch(level, { low: bar.low, high: bar.high,
            previousClose: bars[i - 1]?.close ?? bar.open, at: bar.timestamp },
          plan.direction as "LONG" | "SHORT", current.kind as "REGULAR" | "HALF_DAY", settings);
          if (level.state === "ARMED" && next.state === "PENDING_BREAKOUT" && Date.parse(bar.timestamp) < run.activatedAt.getTime()) {
            return { ...next, state: "EXPIRED" as const }; // Never replay historical entries onto the broker.
          }
          return next;
        });
        for (const position of native.positions) {
          const row = rows.find(o => String(o.positionId) === String(position.identifier));
          const level = row && levels.find(l => String(l.price) === row.level);
          if (!level?.order || Number(position.sl) <= 0) {
            await send(run, makeIntent("close", String(position.ticket)), lease);
            continue;
          }
          const openedAt = Date.parse(axiServerTimestampToUtc(new Date(Number(position.time) * 1000).toISOString()));
          if (Date.parse(bar.timestamp) < openedAt) continue;
          const trailing = updateBertoTrailingStop({ ...level, state: "POSITION_OPEN", currentStop: Number(position.sl) },
            { low: bar.low, high: bar.high });
          levels = levels.map(l => l.price === level.price ? { ...l, favorableExtreme: trailing.favorableExtreme } : l);
          if (trailing.currentStop !== Number(position.sl)) {
            const receipt = await send(run, makeIntent("protect", String(position.ticket), { stopLoss: trailing.currentStop }), lease);
            if (receipt.status !== "CONFIRMED") throw new Error("Il broker non ha confermato il trailing stop.");
            position.sl = trailing.currentStop!;
          }
        }
        book.lastCandle = bar.timestamp;
      }
      book.levels = levels;
      const occupied = hasBertoExecutionExposure(native, rows);
      if (!occupied) {
        const candidate = levels.filter(l => l.state === "PENDING_BREAKOUT" && l.order &&
          !rows.some(r => r.level === String(l.price) && r.createdAt >= run.activatedAt))
          .sort((a, b) => String(a.firstTouchedAt).localeCompare(String(b.firstTouchedAt)))[0];
        if (candidate?.order) {
          // History/QQQ reads may outlive a valid quote. Recheck before a new
          // submission, using the same two-read budget as the initial check.
          const freshEntry = await requireFreshQuote(native);
          if (freshEntry !== native) await reconcile(run, freshEntry);
          native = freshEntry;
          const latestRows = await db.select().from(orders).where(and(eq(orders.userId, run.userId),
            eq(orders.strategyId, profile.id), eq(orders.accountId, run.accountId)));
          if (!hasBertoExecutionExposure(native, latestRows) && Date.now() < Date.parse(exitAt)) {
            const order = candidate.order;
            const sizingStop = settings.stopPoints + (profile.guideStandard ? native.quote.ask - native.quote.bid : 0);
            const volume = bertoVolume(native.balance, sizingStop, settings.riskPercent,
              settings.fixedLots, settings.maximumLots, native.contract);
            const id = digest([profile.id, run.userId, run.activatedAt.toISOString(), current.date, candidate.price]);
            const intent: BertoCommand = { action: "place", requestId: id, accountId: run.accountId,
              ...(profile.guideStandard ? { strategyId: profile.id as "BERTO_VARIANT_2" } : {}),
              brokerSymbol: native.brokerSymbol, settingsHash, side: order.direction === "LONG" ? "buy" : "sell",
              entry: order.entryStop, stopLoss: order.stopLoss, takeProfit: order.takeProfit,
              volume, riskBudget: settings.riskPercent > 0 ? native.balance * settings.riskPercent / 100 :
                volume * settings.stopPoints * native.contract.pointValuePerLot,
              expiresAt: new Date(Math.min(Date.now() + 15_000, Date.parse(exitAt))).toISOString(), sessionExitAt: exitAt };
            const [stillEnabled] = await db.select().from(runs).where(and(eq(runs.userId, run.userId),
              eq(runs.strategyId, profile.id),
              eq(runs.enabled, true), eq(runs.leaseOwner, lease), sql`${runs.leaseUntil} > now()`));
            if (stillEnabled) {
              const created = await db.insert(orders).values({ id, userId: run.userId, strategyId: profile.id, deviceId: run.deviceId,
                accountId: run.accountId, level: String(candidate.price), intent }).onConflictDoNothing().returning();
              if (created.length) {
                try {
                  const receipt = await send(run, intent, lease);
                  if (receipt.accountId !== run.accountId || receipt.requestId !== id) throw new Error("Conferma broker non corrispondente.");
                  await db.update(orders).set({ receipt, brokerOrderId: receipt.orderId ?? null,
                    status: receipt.status === "CONFIRMED" ? "PENDING" : receipt.status === "REJECTED" ? "REJECTED" : "UNCERTAIN",
                    updatedAt: new Date() }).where(eq(orders.id, id));
                } catch {
                  await db.update(orders).set({ status: "UNCERTAIN", error: "Esito da riconciliare, nessun secondo invio." }).where(eq(orders.id, id));
                }
              }
            }
           }
        }
      }
      book = { ...book, phase: "MONITORING", message: "Dati verificati; monitoraggio BERTO DEMO. Gli ordini sono riportati solo con evidenza broker." };
    }
  }
  book = { ...book, comparisonBalance: native.balance, comparisonObservedAt: native.observedAt,
    ...(book.phase === "PAUSED" ? { periodEndedAt: native.observedAt } : {}) };
  await db.update(runs).set({ state: sql`${runs.state} || ${JSON.stringify({ ...cycleStatePatch(book), readTimeoutRetries: 0,
    dataHealth: verifiedBotData(run.state, axiServerTimestampToUtc(new Date(native.quote.time * 1000).toISOString()), book.phase ?? "WAIT_DATA") })}::jsonb`,
    error: null, lastCycleAt: new Date(), leaseUntil: null, leaseOwner: null })
    .where(and(eq(runs.userId, run.userId), eq(runs.strategyId, profile.id), eq(runs.leaseOwner, lease)));
}

export function startBertoDemoScheduler() {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const candidates = await db.select().from(runs).where(or(eq(runs.enabled, true),
        sql`${runs.state}->>'phase' NOT IN ('PAUSED','READY_DEMO')`)).limit(20);
      for (const candidate of candidates) {
        const lease = randomUUID();
        const [run] = await db.update(runs).set({ leaseOwner: lease, leaseUntil: new Date(Date.now() + 90_000) })
          .where(and(eq(runs.userId, candidate.userId), eq(runs.strategyId, candidate.strategyId),
            or(isNull(runs.leaseUntil), lt(runs.leaseUntil, new Date())))).returning();
        if (!run) continue;
        try { await runBertoCycle(run, lease); }
        catch (error) {
          const waiting = error instanceof BertoExpectedWait;
          const staleQuote = error instanceof BertoStaleQuoteError;
          const readRecovery = bertoReadRecovery(error,
            (run.state as Book & { readTimeoutRetries?: unknown }).readTimeoutRetries);
          const readEndpoint = bertoReadFailureEndpoint(error);
          const healthDiagnostic = error instanceof Mt5HealthError ? error.diagnostic : null;
          const failure = { kind: bertoReadFailureKind(error), healthDiagnostic, at: new Date().toISOString() };
          if (!waiting) logger.warn({ strategyId: run.strategyId, failureKind: failure.kind,
            readEndpoint: readEndpoint ?? null, healthDiagnostic, retryDelaySeconds: staleQuote ? BERTO_QUOTE_RETRY_SECONDS : readRecovery.quick ? 3 : BERTO_RULES.reconnectDelaySeconds },
            "BERTO cycle paused; new entries not authorized");
          const patch = cycleStatePatch({ ...(run.state as Book),
            phase: waiting ? error.phase : staleQuote ? "WAIT_QUOTE" : "WAIT_DATA",
            message: waiting ? error.message : staleQuote
              ? "Nessun nuovo ordine autorizzato: attendo una quotazione entro 10 secondi. Recupero automatico dopo una breve attesa."
              : readEndpoint
                ? "Collegamento dati temporaneamente interrotto: recupero automatico in corso. Nessun nuovo ordine finché i dati non sono verificati."
                : "Nessun nuovo ordine autorizzato: la verifica dei dati o del broker non è riuscita. Nuovo controllo automatico programmato.",
          });
          await db.update(runs).set({ error: waiting ? null : error instanceof Error ? error.message : "Verifica broker non riuscita.",
            state: sql`${runs.state} || ${JSON.stringify({ ...patch, lastBrokerFailure: failure, readTimeoutRetries: readRecovery.attempts,
              ...(!waiting ? { dataHealth: failedBotData(run.state, error instanceof Error ? error.message : "Verifica broker non riuscita.") } : {}) })}::jsonb`, lastCycleAt: new Date(),
            leaseUntil: new Date(Date.now() + (waiting ? 60 : staleQuote ? BERTO_QUOTE_RETRY_SECONDS :
              readRecovery.quick ? 3 : BERTO_RULES.reconnectDelaySeconds) * 1000), leaseOwner: null })
            .where(and(eq(runs.userId, run.userId), eq(runs.strategyId, run.strategyId), eq(runs.leaseOwner, lease)));
        }
      }
    } catch (error) { logger.error({ err: error }, "BERTO DEMO scheduler storage unavailable; no order authorized"); }
    finally { busy = false; }
  };
  const interval = setInterval(() => { void tick(); }, 3000);
  interval.unref();
  void tick();
}
