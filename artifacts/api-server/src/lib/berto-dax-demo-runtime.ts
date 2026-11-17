import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders } from "@workspace/db";
import { BERTO_DAX_DEMO_ID, GUIDE_METHODS, bertoProfile } from "./berto-profiles";
import { evaluateGuide, guideClosedDayReason, GuideExpectedWait, localUtc, type GuideBar, type GuideBook } from "./guide-strategies";
import { BertoExpectedWait, cycleStatePatch } from "./berto-demo-review";
import { Mt5OutboundService } from "./broker/outbound-store";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { createDeviceAdapter } from "./broker/execution-device";
import { encodeBertoCommand, type BertoCommand } from "./broker/berto-command";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { createBertoQuoteRecovery } from "./berto-quote-recovery";
import { projectBertoPositionEvidence } from "./berto-native-account";
import { qualifyAccountCashFlows, mergeAccountCashFlows } from "./berto-account-cash-flows";
import { verifiedBotData } from "./bot-data-health";
import { logger } from "./logger";
import type { NativeBertoState } from "./berto-demo-runtime";
import type { GuideSignal } from "./guide-strategies";

type NativeRow = Record<string, number | string>;
type DaxBook = GuideBook & {
  phase?: string;
  message?: string;
  settingsHash?: string;
  initialBalance?: number;
  currency?: string;
  comparisonBalance?: number;
  comparisonObservedAt?: string;
  nativeReadObservedAt?: string;
  nativePositionMetrics?: unknown;
  trailingByPosition?: Record<string, { favorableExtreme: number; lastBar: string }>;
  accountCashFlows?: unknown;
};
type Run = typeof runs.$inferSelect;

const transport = new Mt5OutboundService(mt5OutboundStore);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const nowUtc = () => new Date();
const localDate = (date: Date) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit",
}).format(date);
const localTime = (date: Date) => new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(date);
function nextDaxEntryAt(now: Date) {
  for (let offset = 0; offset < 15; offset++) {
    const date = localDate(new Date(now.getTime() + offset * 86_400_000));
    const start = Date.parse(localUtc(date, "10:00"));
    if (start > now.getTime() && !guideClosedDayReason("BERTO_DAX_0910", date)) return new Date(start);
  }
  return undefined;
}
const closedBar = (bar: GuideBar, durationMs: number, now: Date) =>
  Date.parse(bar.timestamp) + durationMs <= now.getTime();

function settingsHash() {
  return hash({ strategyId: BERTO_DAX_DEMO_ID, method: GUIDE_METHODS.BERTO_DAX_0910,
    channel: "AXI_DEMO_MT5", executionVersion: "1" });
}

function roundStop(price: number, tickSize: number, digits: number, side: "buy" | "sell") {
  const units = price / tickSize;
  const rounded = side === "buy" ? Math.floor(units + 1e-9) : Math.ceil(units - 1e-9);
  return Number((rounded * tickSize).toFixed(digits));
}

export function daxEntryBlock(signal: Pick<GuideSignal, "side" | "entry" | "stop">,
  quote: { bid: number; ask: number }): "spread" | "chase" | null {
  if (quote.ask - quote.bid > 4) return "spread";
  const sideSign = signal.side === "buy" ? 1 : -1;
  const price = signal.side === "buy" ? quote.ask : quote.bid;
  const chase = (price - signal.entry) * sideSign;
  return chase < -1e-8 || chase > Math.abs(signal.entry - signal.stop) * 0.5 + 1e-8 ? "chase" : null;
}

function guideBars(values: Array<{ timestamp: string; open: number; high: number; low: number; close: number }>): GuideBar[] {
  return values.map(({ timestamp, open, high, low, close }) => ({ timestamp, open, high, low, close }));
}

function assertCompleteOpeningRange(bars: GuideBar[], now: Date) {
  const date = localDate(now);
  const start = Date.parse(localUtc(date, "09:00"));
  const range = bars.filter(bar => Date.parse(bar.timestamp) >= start &&
    Date.parse(bar.timestamp) < start + 60 * 60_000 && closedBar(bar, 60_000, now));
  if (range.length !== 60 || range.some((bar, index) => Date.parse(bar.timestamp) !== start + index * 60_000)) {
    throw new Error("Range DAX 09:00–09:59 incompleto: nessun ingresso autorizzato.");
  }
  const openingAt = new Date(start + 60 * 60_000).toISOString();
  if (!bars.some(bar => bar.timestamp === openingAt && closedBar(bar, 60_000, now))) {
    if (now.getTime() < start + 61 * 60_000) {
      throw new BertoExpectedWait("WAIT_FIRST_CANDLE", "In attesa della prima candela M1 chiusa delle 10:00.");
    }
    throw new Error("Candela di apertura DAX delle 10:00 non disponibile.");
  }
}

function validateDaxSnapshot(value: NativeBertoState, run: Run, now: Date) {
  if (value.strategyId !== BERTO_DAX_DEMO_ID || value.normalizedSymbol !== "DAX" ||
    value.accountId !== run.accountId || value.environment !== "DEMO" ||
    !value.executionAvailable || !value.brokerSymbol || !value.currency ||
    !Number.isFinite(Date.parse(value.observedAt)) ||
    Math.abs(now.getTime() - Date.parse(value.observedAt)) > 15_000 ||
    !positive(value.balance) || !positive(value.equity) ||
    !positive(value.quote.bid) || !positive(value.quote.ask) || value.quote.ask < value.quote.bid ||
    !positive(value.contract.tickSize) || !Number.isSafeInteger(value.contract.digits) ||
    !positive(value.contract.minimumLot) || !positive(value.contract.maximumLot) ||
    !positive(value.contract.lotStep) || !positive(value.contract.pointValuePerLot) ||
    !value.marketOccupancy || !Number.isSafeInteger(value.marketOccupancy.orders) ||
    !Number.isSafeInteger(value.marketOccupancy.positions) ||
    !Array.isArray(value.orders) || !Array.isArray(value.positions) ||
    !Array.isArray(value.deals) || !Array.isArray(value.historyOrders)) {
    throw new Error("Dati nativi BERTO 3 incompleti: nessun nuovo ordine autorizzato.");
  }
  return value;
}

async function send(run: Run, intent: BertoCommand, lease: string) {
  const [fenced] = await db.select().from(runs).where(and(
    eq(runs.userId, run.userId), eq(runs.strategyId, BERTO_DAX_DEMO_ID),
    eq(runs.leaseOwner, lease), sql`${runs.leaseUntil} > now()`));
  if (!fenced || (intent.action === "place" && !fenced.enabled)) {
    throw new Error("Autorizzazione o esclusività del ciclo BERTO 3 scaduta.");
  }
  const owner = await mt5OutboundStore.getDevice(run.deviceId);
  if (!owner || owner.clerkUserId !== run.userId || owner.status !== "paired") {
    throw new Error("Associazione MT5 di BERTO 3 non valida.");
  }
  return await transport.request(run.deviceId, encodeBertoCommand(intent), 10_000, true) as
    { status: string; requestId: string; accountId: string; orderId?: string };
}

function intentFor(run: Run, action: BertoCommand["action"], brokerSymbol: string, rulesHash: string,
  ticket?: string, extra: Partial<BertoCommand> = {}): BertoCommand {
  const requestId = hash([BERTO_DAX_DEMO_ID, run.accountId, action, ticket, extra]);
  return { strategyId: BERTO_DAX_DEMO_ID, action, requestId, accountId: run.accountId,
    brokerSymbol, settingsHash: rulesHash, expiresAt: new Date(Date.now() + 15_000).toISOString(),
    ...(ticket ? { ticket } : {}), ...extra };
}

async function reconcile(run: Run, native: NativeBertoState) {
  const rows = await db.select().from(orders).where(and(eq(orders.userId, run.userId),
    eq(orders.strategyId, BERTO_DAX_DEMO_ID), eq(orders.accountId, run.accountId)));
  for (const row of rows) {
    const comment = `${bertoProfile(BERTO_DAX_DEMO_ID).commentPrefix}${row.id.slice(0, 24)}`;
    const pending = native.orders.find(item => item.comment === comment);
    const opening = native.deals.find(item =>
      (String(item.order) === row.brokerOrderId || item.comment === comment) && Number(item.entry) === 0);
    const positionId = row.positionId ?? (opening ? String(opening.position_id) : undefined);
    const position = native.positions.find(item => item.comment === comment ||
      String(item.identifier) === positionId);
    const saved = Array.isArray(row.fills) ? row.fills as NativeRow[] : [];
    const merged = new Map(saved.map(item => [String(item.ticket), item]));
    if (positionId) {
      for (const deal of native.deals.filter(item => String(item.position_id) === positionId)) {
        merged.set(String(deal.ticket), deal);
      }
    }
    const fills = [...merged.values()].sort((a, b) => Number(a.time) - Number(b.time));
    const exits = fills.filter(item => [1, 2, 3].includes(Number(item.entry)));
    const history = native.historyOrders.find(item =>
      item.comment === comment || String(item.ticket) === row.brokerOrderId);
    const terminalStatus = Number(history?.state) === 2 ? "CANCELLED" :
      Number(history?.state) === 6 ? "EXPIRED" : Number(history?.state) === 5 ? "REJECTED" : undefined;
    const status = position ? "OPEN" : pending ? "PENDING" : exits.length ? "CLOSED" : terminalStatus ?? row.status;
    await db.update(orders).set({ status, positionId: positionId ?? (position ? String(position.identifier) : null),
      ...(pending ? { brokerOrderId: String(pending.ticket) } :
        opening ? { brokerOrderId: String(opening.order) } :
          history ? { brokerOrderId: String(history.ticket) } : {}),
      fills, updatedAt: new Date(),
    }).where(and(eq(orders.id, row.id), eq(orders.userId, run.userId),
      eq(orders.strategyId, BERTO_DAX_DEMO_ID)));
  }
}

async function persist(run: Run, lease: string, book: DaxBook, native: NativeBertoState, phase: string,
  message: string, wakeAt?: Date) {
  const quoteAt = axiServerTimestampToUtc(new Date(Number(native.quote.time) * 1000).toISOString());
  const statePatch = {
    ...cycleStatePatch({ ...book, phase, message }),
    phase, message, settingsHash: settingsHash(),
    comparisonBalance: native.balance, comparisonObservedAt: native.observedAt,
    nativeReadObservedAt: native.observedAt,
    nativePositionMetrics: projectBertoPositionEvidence({ ...native, strategyId: BERTO_DAX_DEMO_ID }),
    dataHealth: verifiedBotData(run.state, quoteAt, phase),
    readTimeoutRetries: 0,
  };
  await db.update(runs).set({ state: sql`${runs.state} || ${JSON.stringify(statePatch)}::jsonb`,
    error: null, lastCycleAt: new Date(), leaseUntil: wakeAt ?? null, leaseOwner: null,
  }).where(and(eq(runs.userId, run.userId), eq(runs.strategyId, BERTO_DAX_DEMO_ID),
    eq(runs.leaseOwner, lease)));
}

export async function runBertoDaxDemoCycle(run: Run, lease: string) {
  const owner = await mt5OutboundStore.getDevice(run.deviceId);
  if (!owner || owner.clerkUserId !== run.userId || owner.status !== "paired") {
    throw new Error("PC MT5 di BERTO 3 non più associato.");
  }
  let now = nowUtc();
  const readNative = async () => validateDaxSnapshot(
    await transport.request(run.deviceId, "berto/state?strategyId=BERTO_DAX_0910_DEMO", 10_000) as NativeBertoState,
    run, nowUtc(),
  );
  let native = await readNative();
  now = nowUtc();
  const requireFreshQuote = createBertoQuoteRecovery({ read: readNative });
  const cashFlows = qualifyAccountCashFlows(
    native.accountCashFlows, run.accountId, native.currency, native.observedAt);
  const metricsPatch = {
    nativeReadObservedAt: native.observedAt,
    nativePositionMetrics: projectBertoPositionEvidence({ ...native, strategyId: BERTO_DAX_DEMO_ID }),
    ...(cashFlows ? { accountCashFlows: mergeAccountCashFlows(
      (run.state as DaxBook).accountCashFlows as import("./berto-account-cash-flows").AccountCashFlows | undefined,
      cashFlows,
    ) } : {}),
  };
  await db.update(runs).set({ state: sql`${runs.state} || ${JSON.stringify(metricsPatch)}::jsonb` })
    .where(and(eq(runs.userId, run.userId), eq(runs.strategyId, BERTO_DAX_DEMO_ID),
      eq(runs.leaseOwner, lease), sql`${runs.leaseUntil} > now()`));
  run = { ...run, state: { ...(run.state as DaxBook), ...metricsPatch } };
  await reconcile(run, native);
  const book = structuredClone(run.state ?? {}) as DaxBook;
  const rulesHash = settingsHash();
  let today = localDate(now);
  let exitAt = localUtc(today, "21:55");
  let activeOrders = await db.select().from(orders).where(and(
    eq(orders.userId, run.userId), eq(orders.strategyId, BERTO_DAX_DEMO_ID),
    eq(orders.accountId, run.accountId),
    sql`${orders.status} IN ('SUBMITTING','UNCERTAIN','PENDING','OPEN')`));
  const entryTime = localTime(now);
  let entryWindowOpen = !guideClosedDayReason("BERTO_DAX_0910", today) &&
    entryTime >= "10:00" && entryTime < "15:00";
  if (entryWindowOpen || native.orders.length || native.positions.length || activeOrders.length) {
    native = await requireFreshQuote(native);
    now = nowUtc();
    today = localDate(now);
    exitAt = localUtc(today, "21:55");
    entryWindowOpen = !guideClosedDayReason("BERTO_DAX_0910", today) &&
      localTime(now) >= "10:00" && localTime(now) < "15:00";
    await reconcile(run, native);
    activeOrders = await db.select().from(orders).where(and(
      eq(orders.userId, run.userId), eq(orders.strategyId, BERTO_DAX_DEMO_ID),
      eq(orders.accountId, run.accountId),
      sql`${orders.status} IN ('SUBMITTING','UNCERTAIN','PENDING','OPEN')`));
  }
  const pastStoredExit = activeOrders.some(order => {
    const intent = record(order.intent) ? order.intent : {};
    return typeof intent.sessionExitAt === "string" && Number.isFinite(Date.parse(intent.sessionExitAt)) &&
      Date.parse(intent.sessionExitAt) <= now.getTime();
  });
  const mustClose = !run.enabled || now.getTime() >= Date.parse(exitAt) || pastStoredExit;
  if (mustClose) {
    for (const order of native.orders) {
      const result = await send(run, intentFor(run, "cancel", native.brokerSymbol, rulesHash, String(order.ticket)), lease);
      if (result.status !== "CONFIRMED") throw new Error("Annullamento ordine BERTO 3 non confermato dal broker.");
    }
    for (const position of native.positions) {
      const result = await send(run, intentFor(run, "close", native.brokerSymbol, rulesHash, String(position.ticket)), lease);
      if (result.status !== "CONFIRMED") throw new Error("Chiusura posizione BERTO 3 non confermata dal broker.");
    }
    const phase = native.orders.length || native.positions.length ? "PAUSING" :
      activeOrders.length ? "RECONCILING" : run.enabled ? "WAIT_SESSION" : "PAUSED";
    await persist(run, lease, book, native, phase,
      "Nessun nuovo ingresso; ordini e posizioni BERTO 3 vengono verificati sul conto DEMO MT5.");
    return;
  }

  if (!entryWindowOpen && !native.orders.length && !native.positions.length && !activeOrders.length) {
    const phase = "WAIT_SESSION";
    await persist(run, lease, book, native, phase,
      guideClosedDayReason("BERTO_DAX_0910", today) ?? "Fuori dalla finestra DAX 10:00–15:00; nessun nuovo ordine.",
      nextDaxEntryAt(now));
    return;
  }

  const broker = createDeviceAdapter(run.deviceId);
  const [m1Raw, m15Raw, d1Raw] = await Promise.all([
    broker.getNativeCandles({ accountId: run.accountId, symbol: "DAX", timeframe: "M1", count: 600 }),
    broker.getNativeCandles({ accountId: run.accountId, symbol: "DAX", timeframe: "M15", count: 2500 }),
    broker.getNativeCandles({ accountId: run.accountId, symbol: "DAX", timeframe: "D1", count: 20 }),
  ]);
  const m1 = guideBars(m1Raw);
  const m15 = guideBars(m15Raw.filter(bar => closedBar(bar, 15 * 60_000, now)));
  const d1 = guideBars(d1Raw);
  if (d1.length < 20) throw new Error("Servono 20 candele D1 MT5 chiuse per il trailing BERTO 3.");
  if (entryWindowOpen) assertCompleteOpeningRange(m1, now);
  let lastM1 = m1.filter(bar => closedBar(bar, 60_000, now)).at(-1);
  if (!lastM1 || now.getTime() - (Date.parse(lastM1.timestamp) + 60_000) > 2 * 60_000) {
    throw new Error("Candele M1 DAX non aggiornate: nessun nuovo ordine autorizzato.");
  }

  native = await requireFreshQuote(native);
  now = nowUtc();
  today = localDate(now);
  exitAt = localUtc(today, "21:55");
  entryWindowOpen = !guideClosedDayReason("BERTO_DAX_0910", today) &&
    localTime(now) >= "10:00" && localTime(now) < "15:00";
  lastM1 = m1.filter(bar => closedBar(bar, 60_000, now)).at(-1);
  if (!lastM1 || now.getTime() - (Date.parse(lastM1.timestamp) + 60_000) > 2 * 60_000) {
    throw new Error("Candele M1 DAX non aggiornate al controllo del prezzo: nessun ordine autorizzato.");
  }
  await reconcile(run, native);
  activeOrders = await db.select().from(orders).where(and(
    eq(orders.userId, run.userId), eq(orders.strategyId, BERTO_DAX_DEMO_ID),
    eq(orders.accountId, run.accountId),
    sql`${orders.status} IN ('SUBMITTING','UNCERTAIN','PENDING','OPEN')`));
  const occupied = native.orders.length > 0 || native.positions.length > 0;
  const marketClear = native.marketOccupancy!.orders === native.orders.length &&
    native.marketOccupancy!.positions === native.positions.length;
  if (native.positions.length) {
    const trailingByPosition = { ...(book.trailingByPosition ?? {}) };
    for (const position of native.positions) {
      const row = activeOrders.find(order => String(order.positionId) === String(position.identifier) ||
        `${bertoProfile(BERTO_DAX_DEMO_ID).commentPrefix}${order.id.slice(0, 24)}` === position.comment);
      if (!row || !positive(Number(position.sl)) || !positive(Number(position.price_open))) {
        const result = await send(run, intentFor(run, "close", native.brokerSymbol, rulesHash, String(position.ticket)), lease);
        if (result.status !== "CONFIRMED") throw new Error("Posizione BERTO 3 non protetta: chiusura non confermata.");
        continue;
      }
      const intent = row.intent as Record<string, unknown>;
      const entry = Number(position.price_open);
      const initialStop = Number(intent.stopLoss);
      const initialRisk = Math.abs(entry - initialStop);
      const distance = 0.3 * d1.slice(-20).reduce((sum, bar) => sum + bar.high - bar.low, 0) / 20;
      if (!positive(initialRisk) || !positive(distance)) throw new Error("Trailing DAX non verificabile.");
      const key = String(position.identifier ?? position.ticket);
      const previous = trailingByPosition[key];
      let extreme = previous?.favorableExtreme ?? entry;
      const openedAt = axiServerTimestampToUtc(new Date(Number(position.time) * 1000).toISOString());
      const from = previous?.lastBar ? Date.parse(previous.lastBar) : Date.parse(openedAt);
      const isBuy = Number(position.type) === 0;
      const afterOpen = m1.filter(bar => closedBar(bar, 60_000, now) &&
        Date.parse(bar.timestamp) >= from && Date.parse(bar.timestamp) >= Date.parse(openedAt));
      for (const bar of afterOpen) extreme = isBuy ? Math.max(extreme, bar.high) : Math.min(extreme, bar.low);
      const signedMove = (extreme - entry) * (isBuy ? 1 : -1);
      let stop = Number(position.sl);
      if (signedMove >= 1.5 * initialRisk) {
        const target = roundStop(extreme - (isBuy ? 1 : -1) * distance,
          native.contract.tickSize!, native.contract.digits!, isBuy ? "buy" : "sell");
        if ((target - stop) * (isBuy ? 1 : -1) > 1e-8) {
          const receipt = await send(run, intentFor(run, "protect", native.brokerSymbol, rulesHash,
            String(position.ticket), { stopLoss: target }), lease);
          if (receipt.status !== "CONFIRMED") throw new Error("Trailing stop BERTO 3 non confermato dal broker.");
          stop = target;
        }
      }
      const lastBar = afterOpen.at(-1)?.timestamp ?? previous?.lastBar ?? openedAt;
      trailingByPosition[key] = { favorableExtreme: extreme, lastBar };
    }
    book.trailingByPosition = trailingByPosition;
  }

  if (!marketClear) {
    await persist(run, lease, book, native, "WAIT_DATA",
      "Il DAX ha ordini o posizioni non attribuiti a BERTO 3; nessun nuovo ingresso finché non sono chiariti.");
    return;
  }

  let decision: ReturnType<typeof evaluateGuide>;
  try {
    decision = evaluateGuide({
      id: "BERTO_DAX_0910", now, activatedAt: run.activatedAt,
      bid: native.quote.bid, ask: native.quote.ask, pip: native.contract.tickSize!,
      balance: native.balance, equity: native.equity!, m1, m5: [], m15, d1,
      book, hasExposure: occupied, closedThrough: lastM1.timestamp,
    });
  } catch (error) {
    if (error instanceof GuideExpectedWait) throw new BertoExpectedWait(error.waitPhase, error.message);
    throw error;
  }
  book.date = decision.book.date;
  book.consumed = decision.book.consumed;
  book.touched = decision.book.touched;
  book.dayEquity = decision.book.dayEquity;
  book.highWater = decision.book.highWater;
  book.previousBid = decision.book.previousBid;
  book.previousQuoteAt = decision.book.previousQuoteAt;
  if (!entryWindowOpen) {
    await persist(run, lease, book, native, "MONITORING",
      "Posizione BERTO 3 monitorata fuori dalla finestra d’ingresso; nessun nuovo ordine.");
    return;
  }

  const allRows = await db.select().from(orders).where(and(eq(orders.userId, run.userId),
    eq(orders.strategyId, BERTO_DAX_DEMO_ID), eq(orders.accountId, run.accountId)));
  const alreadyTradedToday = allRows.some(order => localDate(order.createdAt) === today);
  const signal = entryWindowOpen && !alreadyTradedToday ? decision.signals[0] : undefined;
  if (signal && !occupied) {
    const blocked = daxEntryBlock(signal, native.quote);
    if (blocked) {
      book.consumed = (decision.book.consumed ?? []).filter(key => key !== signal.key);
      const reason = blocked === "spread"
        ? "Spread DAX oltre 4 punti: nessun ordine inviato, nuovo controllo al prossimo ciclo."
        : "Prezzo DAX fuori dalla soglia d’inseguimento di 0,5R: nessun ordine inviato.";
      await persist(run, lease, book, native, "WAIT_DATA", reason);
      return;
    }
  }
  if (signal && !occupied) {
    const side = signal.side;
    const tick = native.contract.tickSize!;
    const stopLoss = roundStop(signal.stop, tick, native.contract.digits!, side);
    const quote = side === "buy" ? native.quote.ask : native.quote.bid;
    const stopDistance = Math.abs(quote - stopLoss);
    const volume = Number((Math.floor((native.balance * 0.005 /
      (stopDistance * native.contract.pointValuePerLot)) / native.contract.lotStep) *
      native.contract.lotStep).toFixed(8));
    if (!positive(volume) || volume < native.contract.minimumLot || volume > native.contract.maximumLot) {
      throw new Error("Il rischio BERTO 3 non consente un lotto MT5 valido; nessun ordine inviato.");
    }
    const id = hash([BERTO_DAX_DEMO_ID, run.userId, run.activatedAt.toISOString(), today, signal.key]);
    const command: BertoCommand = {
      strategyId: BERTO_DAX_DEMO_ID, action: "place", requestId: id, accountId: run.accountId,
      brokerSymbol: native.brokerSymbol, settingsHash: rulesHash, side, volume,
      entry: signal.entry, stopLoss, takeProfit: null, riskBudget: native.balance * 0.005,
      expiresAt: new Date(Math.min(Date.now() + 15_000, Date.parse(exitAt))).toISOString(),
      sessionExitAt: exitAt,
    };
    const [stillEnabled] = await db.select().from(runs).where(and(
      eq(runs.userId, run.userId), eq(runs.strategyId, BERTO_DAX_DEMO_ID),
      eq(runs.enabled, true), eq(runs.leaseOwner, lease), sql`${runs.leaseUntil} > now()`));
    if (stillEnabled) {
      const created = await db.insert(orders).values({ id, userId: run.userId,
        strategyId: BERTO_DAX_DEMO_ID, deviceId: run.deviceId, accountId: run.accountId,
        level: String(signal.entry), intent: command }).onConflictDoNothing().returning();
      if (created.length) {
        try {
          const receipt = await send(run, command, lease);
          if (receipt.accountId !== run.accountId || receipt.requestId !== id) {
            throw new Error("Conferma BERTO 3 non corrispondente.");
          }
          await db.update(orders).set({ receipt, brokerOrderId: receipt.orderId ?? null,
            status: receipt.status === "CONFIRMED" ? "PENDING" :
              receipt.status === "REJECTED" ? "REJECTED" : "UNCERTAIN",
            updatedAt: new Date(),
          }).where(eq(orders.id, id));
        } catch {
          await db.update(orders).set({ status: "UNCERTAIN",
            error: "Esito broker da riconciliare; nessun secondo invio." }).where(eq(orders.id, id));
        }
      }
    }
  }
  await persist(run, lease, book, native, "MONITORING", decision.message);
}

export function logBertoDaxDemoFailure(run: Run, error: unknown) {
  logger.warn({ strategyId: BERTO_DAX_DEMO_ID, userId: run.userId,
    error: error instanceof Error ? error.message : "Errore ciclo DAX" },
  "BERTO 3 DEMO cycle failed closed; no new order authorized");
}
