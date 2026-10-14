import { and, eq, sql } from "drizzle-orm";
import { db, bertoDemoRunsTable as runs } from "@workspace/db";
import type { BertoDemoReview } from "@workspace/api-zod";
import type { BertoDailyPlan, BertoLevelState } from "./bertoGoldenSetup";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { Mt5OutboundService } from "./broker/outbound-store";
import { Mt5BridgeAdapter } from "./broker/mt5-bridge-adapter";
import { bertoVolume, validateNativeBertoState, sessionExitUtc } from "./berto-demo-runtime";
import { resolveNyseSessions } from "./nyseCalendar";
import { buildBertoSessionReview } from "./berto-demo-review";
import { BERTO_MAIN_ID } from "./berto-profiles";

export async function reviewBertoNativeSession(userId: string): Promise<BertoDemoReview> {
  const [run] = await db.select().from(runs).where(and(eq(runs.userId, userId), eq(runs.strategyId, BERTO_MAIN_ID)));
  if (!run) throw new Error("Nessuna esecuzione DEMO registrata da verificare.");
  const book = run.state as { date?: string; plan?: BertoDailyPlan; levels?: BertoLevelState[] };
  if (!book.date || !book.plan || !Array.isArray(book.levels)) {
    throw new Error("Nessun piano di sessione registrato: attendere dati e piano validi.");
  }
  const device = await mt5OutboundStore.getDevice(run.deviceId);
  if (!device || device.clerkUserId !== userId || device.status !== "paired") {
    throw new Error("Il PC dell'esecuzione non è più associato a questo account.");
  }
  const transport = new Mt5OutboundService(mt5OutboundStore);
  // This is a read command. No execution intent is created anywhere in this review.
  const native = validateNativeBertoState(await transport.request(run.deviceId, "berto/state", 10_000),
    run.accountId, new Date());
  const brokerParameterErrors: string[] = [];
  try {
    const settings = book.plan.settings;
    bertoVolume(native.balance, settings.stopPoints ?? 13, settings.riskPercent,
      settings.fixedLots ?? 0.01, settings.maximumLots ?? 50, native.contract);
  } catch (error) {
    brokerParameterErrors.push(error instanceof Error ? error.message : "Lotto e rischio non compatibili con il contratto Axi.");
  }
  const calendar = resolveNyseSessions(book.date);
  if (calendar.state !== "READY") throw new Error(calendar.reason);
  const now = new Date();
  const session = calendar.current;
  const exitAt = sessionExitUtc(session.forcedExitAt!, new Date(session.openAt!));
  const through = new Date(Math.min(
    Math.floor(now.getTime() / 60_000) * 60_000 - 60_000, Date.parse(exitAt) - 60_000,
  )).toISOString();
  if (through < session.openAt!) throw new Error("La prima candela M1 della sessione non è ancora chiusa.");
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: run.deviceId },
    outboundTransport: transport,
  });
  const candles = await adapter.getNativeCandles({
    accountId: run.accountId, symbol: "US500", timeframe: "M1", from: session.openAt!, to: through,
  });
  const review = buildBertoSessionReview({
    plan: book.plan, runtimeLevels: book.levels, candles, sessionDate: book.date,
    openAt: session.openAt!, through, exitAt, activatedAt: run.activatedAt.toISOString(),
    reviewedAt: new Date().toISOString(), brokerParameterErrors,
  });
  // Endpoint-specific atomic write: never replace trading state or authorization.
  await db.update(runs).set({
    state: sql`jsonb_set(${runs.state}, '{sessionReview}', ${JSON.stringify(review)}::jsonb, true)`,
  }).where(and(eq(runs.userId, userId), eq(runs.strategyId, BERTO_MAIN_ID), eq(runs.deviceId, run.deviceId),
    eq(runs.activatedAt, run.activatedAt)));
  return review;
}
