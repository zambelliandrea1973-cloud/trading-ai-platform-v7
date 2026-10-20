import { and, eq, sql } from "drizzle-orm";
import { db, bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders } from "@workspace/db";
import { GUIDE_METHODS, GUIDE_NATIVE_EXECUTION_RELEASED, isGuideMethod, bertoProfileSettings, bertoStatePath } from "./berto-profiles";
import { bertoTransport, bertoVolume, digest, qqqSource, reconcileBertoNative, sendBertoIntent,
  validateNativeBertoState, type NativeBertoState } from "./berto-demo-runtime";
import { createBertoQuoteRecovery } from "./berto-quote-recovery";
import { axiServerTimestampToUtc } from "./broker/axi-time";
import { hasStrategyEntitlement } from "./strategyEntitlements";
import { resolveNyseSessions } from "./nyseCalendar";
import { evaluateGuide, clock, assertGuideBars, type GuideBar, type GuideBook, type GuideSignal } from "./guide-strategies";
import type { BertoCommand } from "./broker/berto-command";

type Run = typeof runs.$inferSelect;
type RawBar = { time: number; open: number; high: number; low: number; close: number };
type GuideNative = NativeBertoState & { guideExecutionVersion: number; equity: number; pipSize: number;
  guideData: Record<"m1" | "m5" | "m15" | "d1", RawBar[]>; guideDataError?: string };
type SavedBook = GuideBook & { settingsHash?: string; phase?: string; message?: string;
  extremes?: Record<string, number>; lastTrailingBar?: string; connectionVerifiedAt?: string };

export function validateGuideNative(value: NativeBertoState): GuideNative {
  const n = value as GuideNative;
  if (n.guideExecutionVersion !== 1 || !Number.isFinite(n.equity) || n.equity <= 0 ||
    !Number.isFinite(n.pipSize) || n.pipSize <= 0 || !n.guideData ||
    !["m1", "m5", "m15", "d1"].every(k => Array.isArray(n.guideData[k as keyof typeof n.guideData]))) {
    throw new Error("Aggiorna il bridge per le strategie numerate e verifica simbolo, storico e conto Axi DEMO.");
  }
  if (n.guideDataError) throw new Error(n.guideDataError);
  return n;
}
const normalize = (rows: RawBar[]) => rows.map(({ time, ...bar }) => ({ ...bar,
  timestamp: axiServerTimestampToUtc(new Date(time * 1000).toISOString()) }));
const terminal = new Set(["CLOSED", "CANCELLED", "EXPIRED", "REJECTED"]);

export async function runGuideCycle(run: Run, lease: string) {
  if (!isGuideMethod(run.strategyId)) throw new Error("Metodo non supportato.");
  const id = run.strategyId, method = GUIDE_METHODS[id], now = new Date();
  const settingsHash = digest({ rules: method, settings: bertoProfileSettings(id) });
  const read = async () => validateNativeBertoState(await bertoTransport.request(run.deviceId,
    bertoStatePath(id), 10_000), run.accountId, new Date(), id);
  let native = await read();
  await reconcileBertoNative(run, native);
  let book = structuredClone(run.state ?? {}) as SavedBook;
  const [fresh] = await db.select().from(runs).where(and(eq(runs.userId, run.userId),
    eq(runs.strategyId, id), eq(runs.leaseOwner, lease), sql`${runs.leaseUntil} > now()`));
  if (!fresh) return;
  const rows = await db.select().from(orders).where(and(eq(orders.userId, run.userId), eq(orders.strategyId, id),
    eq(orders.accountId, run.accountId)));
  const closing = !GUIDE_NATIVE_EXECUTION_RELEASED || !fresh.enabled || book.settingsHash !== settingsHash ||
    !await hasStrategyEntitlement(run.userId, "BERTO_GOLDEN_SETUP");
  const command = (action: BertoCommand["action"], ticket: string, extra: Partial<BertoCommand> = {}): BertoCommand => ({
    action, strategyId: id, accountId: run.accountId, brokerSymbol: native.brokerSymbol, settingsHash, ticket,
    requestId: digest([id, run.accountId, action, ticket, extra,
      action === "close" ? native.positions.find(p => String(p.ticket) === ticket)?.volume : null]),
    expiresAt: new Date(Date.now() + 15000).toISOString(), ...extra,
  });
  const confirmed = async (intent: BertoCommand) => {
    const r = await sendBertoIntent(run, intent, lease);
    if (r.status !== "CONFIRMED") throw new Error("Protezione o chiusura Axi non confermata: nessun nuovo ingresso.");
  };
  const rowFor = (item: Record<string, string | number>) => rows.find(r =>
    item.comment === `${importPrefix(id)}${r.id.slice(0, 24)}` || String(item.identifier) === r.positionId);
  const due = (r: typeof rows[number] | undefined) => {
    const intent = r?.intent as BertoCommand | undefined;
    return !intent?.sessionExitAt || Date.now() >= Date.parse(intent.sessionExitAt);
  };
  let exitCommands = 0;
  for (const item of native.orders) {
    const row = rowFor(item);
    const intent = row?.intent as BertoCommand | undefined;
    const groupRows = rows.filter(r => (r.intent as BertoCommand).entryGroup === intent?.entryGroup);
    const filled = groupRows.filter(r => r.fills && (r.fills as unknown[]).length > 0);
    const groupFinished = id === "BERTO_FADE_QQQ" && filled.length > 0 && filled.every(r => r.status === "CLOSED");
    if (closing || due(row) || groupFinished) { await confirmed(command("cancel", String(item.ticket))); exitCommands++; }
  }
  for (const item of native.positions) {
    if (closing || due(rowFor(item)) || Number(item.sl) <= 0) {
      await confirmed(command("close", String(item.ticket))); exitCommands++;
    }
  }
  if (closing || exitCommands) {
    const unresolved = rows.some(r => !terminal.has(r.status));
    await save({ ...book, phase: native.positions.length || native.orders.length ? "PAUSING" :
      unresolved ? "RECONCILING" : fresh.enabled ? "WAIT_SESSION" : "PAUSED",
      message: "Attendo esclusivamente riconciliazione, cancellazioni e chiusure Axi DEMO." });
    return;
  }
  // Entries and strategy calculations require qualified native evidence; exits
  // above remain possible even when candle history is unavailable.
  const n = validateGuideNative(native), bars = {
    m1: normalize(n.guideData.m1), m5: normalize(n.guideData.m5),
    m15: normalize(n.guideData.m15), d1: normalize(n.guideData.d1),
  };
  for (const bs of Object.values(bars)) assertGuideBars(bs, now);
  const recover = createBertoQuoteRecovery({ read });
  native = await recover(native);
  const cal = resolveNyseSessions(clock(now, "America/New_York").date);
  let usa: { openAt: string; exitAt: string; halfDay: boolean } | undefined, qqq;
  if (cal.state === "READY") {
    usa = { openAt: cal.current.openAt!, exitAt: cal.current.forcedExitAt!, halfDay: cal.current.kind === "HALF_DAY" };
    if (["BERTO_FADE_QQQ", "BERTO_STRADDLE_QQQ"].includes(id)) {
      const answer = await qqqSource.getPreviousDaily({ sessionDate: cal.current.date,
        previousSessionDate: cal.previous.date, sessionKind: cal.current.kind as "REGULAR" | "HALF_DAY",
        previousSessionKind: cal.previous.kind as "REGULAR" | "HALF_DAY", dataSource: "YAHOO", now });
      if (answer.state !== "READY") throw new Error(answer.reason);
      qqq = answer.data.candle;
    }
  }
  const exposure = native.positions.length > 0 || native.orders.length > 0 || rows.some(r => !terminal.has(r.status));
  const decision = evaluateGuide({ id, now, activatedAt: run.activatedAt, bid: native.quote.bid, ask: native.quote.ask,
    pip: n.pipSize, balance: native.balance, equity: n.equity, ...bars, book, usa, qqq, hasExposure: exposure });
  const extremes = { ...book.extremes };
  // Every trailing extreme starts at the native fill, never at a pre-fill high.
  for (const position of native.positions) {
    const row = rowFor(position);
    if (!row) throw new Error("Posizione senza attribuzione persistente: nessun nuovo ingresso.");
    const intent = row.intent as BertoCommand & { initialRisk?: number; groupTarget?: number };
    const buy = Number(position.type) === 0, sign = buy ? 1 : -1, ticket = String(position.ticket);
    const opened = axiServerTimestampToUtc(new Date(Number(position.time) * 1000).toISOString());
    const since = bars.m1.filter(b => b.timestamp >= new Date(Math.ceil(Date.parse(opened) / 60000) * 60000).toISOString() &&
      Date.parse(b.timestamp) + 60000 <= now.getTime());
    const previous = extremes[ticket] ?? Number(position.price_open);
    const favorable = buy ? Math.max(previous, ...since.map(b => b.high)) : Math.min(previous, ...since.map(b => b.low));
    const extreme = id === "BERTO_USDJPY_ASIA" ? buy ? Math.max(favorable, native.quote.bid) :
      Math.min(favorable, native.quote.ask) : favorable;
    extremes[ticket] = extreme;
    const initialRisk = Math.abs(Number(intent.entry) - Number(intent.stopLoss));
    const distance = id === "BERTO_NASDAQ_ASIA" ? 2 * initialRisk :
      id === "BERTO_USDJPY_ASIA" ? 3 * initialRisk : decision.trailingDistance;
    let nextStop = Number(position.sl);
    if (distance && (extreme - Number(position.price_open)) * sign + 1e-8 >= decision.trailingActivation) {
      const target = extreme - sign * distance;
      const step = id === "BERTO_USDJPY_ASIA" ? 0.5 * n.pipSize : 1e-8;
      if ((target - nextStop) * sign >= step) nextStop = Number(target.toFixed(8));
    }
    let tp = Number(position.tp);
    if (id === "BERTO_FADE_QQQ" && intent.entryGroup) {
      const legs = rows.filter(r => (r.intent as BertoCommand).entryGroup === intent.entryGroup &&
        (r.fills as unknown[]).length > 0);
      if (legs.length >= 2 && intent.groupTarget) tp = intent.groupTarget;
    }
    if (nextStop !== Number(position.sl) || tp !== Number(position.tp)) {
      await confirmed(command("protect", ticket, { stopLoss: nextStop, takeProfit: tp || null }));
    }
  }
  book = { ...book, ...decision.book, extremes, phase: "MONITORING", message: decision.message };
  if (!exposure) {
    for (const signal of decision.signals) {
      native = await recover(await read()); // immediately before the side effect, not before slow QQQ/history reads
      await reconcileBertoNative(run, native);
      if (native.positions.length || native.orders.length) break;
      await submit(signal);
    }
  }
  await save(book);

  async function save(state: SavedBook) {
    await db.update(runs).set({ state: sql`${runs.state} || ${JSON.stringify(state)}::jsonb`, error: null,
      lastCycleAt: new Date(), leaseUntil: null, leaseOwner: null })
      .where(and(eq(runs.userId, run.userId), eq(runs.strategyId, id), eq(runs.leaseOwner, lease)));
  }
  async function submit(signal: GuideSignal) {
    if (Date.now() >= Date.parse(signal.exitAt)) return;
    const spread = native.quote.ask - native.quote.bid, legs = signal.groupLegs ?? 1;
    const group = digest([id, run.userId, run.accountId, signal.group]);
    const distance = signal.groupDistances ? signal.groupDistances.reduce((a, b) => a + b, 0) + legs * spread :
      Math.abs(signal.entry - signal.stop) + spread;
    const lots = bertoVolume(native.balance, distance, signal.riskPercent, 0, 50, native.contract);
    const sign = signal.side === "buy" ? 1 : -1;
    for (let leg = 0; leg < legs; leg++) {
      const identity = digest([id, run.userId, run.accountId, signal.key, leg]);
      const entry = signal.entry - sign * leg * 5;
      const riskBudget = lots * (Math.abs(entry - signal.stop) + spread) * native.contract.pointValuePerLot;
      const intent: BertoCommand & { groupTarget?: number } = {
        strategyId: id, action: "place", requestId: identity, accountId: run.accountId, brokerSymbol: native.brokerSymbol,
        settingsHash, side: signal.side, orderKind: leg ? "limit" : signal.kind, entryGroup: group,
        entry, stopLoss: signal.stop, takeProfit: leg ? signal.groupTarget! : signal.tp,
        volume: lots, riskBudget, sessionExitAt: signal.exitAt,
        expiresAt: new Date(Math.min(Date.now() + 15000, Date.parse(signal.exitAt))).toISOString(),
      };
      // Group target is local persisted metadata, never an arbitrary bridge command.
      const [row] = await db.insert(orders).values({ id: identity, userId: run.userId, strategyId: id,
        accountId: run.accountId, deviceId: run.deviceId, level: signal.key,
        intent: { ...intent, groupTarget: signal.groupTarget } }).onConflictDoNothing().returning();
      if (!row) break; // Restart/pause/resume can never repeat today's intent.
      try {
        const receipt = await sendBertoIntent(run, intent, lease);
        if (receipt.requestId !== identity || receipt.accountId !== run.accountId) throw new Error("Conferma non corrispondente.");
        const status = receipt.status === "CONFIRMED" ? "PENDING" : receipt.status === "REJECTED" ? "REJECTED" : "UNCERTAIN";
        await db.update(orders).set({ status, receipt, brokerOrderId: receipt.orderId ?? null, updatedAt: new Date(),
          error: status === "REJECTED" ? String((receipt as { reason?: string }).reason ?? "Rifiuto broker.") : null })
          .where(eq(orders.id, identity));
        if (status !== "PENDING") break;
      } catch {
        await db.update(orders).set({ status: "UNCERTAIN", error: "Esito incerto: riconciliazione obbligatoria, nessun reinvio." })
          .where(eq(orders.id, identity));
        break;
      }
    }
  }
}
function importPrefix(id: string) {
  const method = isGuideMethod(id) ? GUIDE_METHODS[id] : null;
  if (!method) throw new Error("Metodo sconosciuto.");
  return `BZ${method.number}_`;
}
