import { and, eq, isNull, lt, or } from "drizzle-orm";
import { db, mt5ReadVerificationsTable } from "@workspace/db";
import { GetMt5ReadVerificationResponse, type Mt5ReadVerificationReport } from "@workspace/api-zod";
import type { Mt5BridgeAdapter } from "./mt5-bridge-adapter";
import { axiTimestamp, romeTimestamp } from "./axi-time";

export type ReadVerificationAdapter = Pick<Mt5BridgeAdapter,
  "getStatus" | "getAccountSnapshot" | "getNativeCandles" | "recordDataReadSuccess" | "recordDataReadFailure"> &
  Partial<Pick<Mt5BridgeAdapter, "getVerifiedQuote">>;

export interface ReadVerificationStore {
  load(deviceId: string): Promise<Mt5ReadVerificationReport | null>;
  claim(deviceId: string, startedAt: Date, attemptId: string): Promise<boolean>;
  save(deviceId: string, attemptId: string, report: Mt5ReadVerificationReport): Promise<boolean>;
  release(deviceId: string, attemptId: string): Promise<void>;
}

export class PostgresReadVerificationStore implements ReadVerificationStore {
  async load(deviceId: string): Promise<Mt5ReadVerificationReport | null> {
    const [row] = await db.select({ report: mt5ReadVerificationsTable.report })
      .from(mt5ReadVerificationsTable).where(eq(mt5ReadVerificationsTable.deviceId, deviceId)).limit(1);
    const report = GetMt5ReadVerificationResponse.parse({ report: row?.report ?? null }).report;
    // Old successes predate UTC qualification. Never relabel an old raw epoch as a new proof.
    if (report?.candlesVerified && !report.clockAligned) {
      return { ...report, candlesVerified: false, candleCount: 0,
        latestCandleAt: null, latestClose: null, latestCandleAxiAt: null,
        latestCandleRomeAt: null, clockAligned: false, reason: "clock_unverified" };
    }
    return report;
  }

  async claim(deviceId: string, startedAt: Date, attemptId: string): Promise<boolean> {
    const [row] = await db.insert(mt5ReadVerificationsTable).values({ deviceId, startedAt, attemptId })
      .onConflictDoUpdate({
        target: mt5ReadVerificationsTable.deviceId,
        set: { startedAt, attemptId },
        setWhere: or(isNull(mt5ReadVerificationsTable.startedAt),
          lt(mt5ReadVerificationsTable.startedAt, new Date(startedAt.getTime() - 120_000))),
      }).returning({ deviceId: mt5ReadVerificationsTable.deviceId });
    return Boolean(row);
  }

  async save(deviceId: string, attemptId: string, report: Mt5ReadVerificationReport): Promise<boolean> {
    const [row] = await db.update(mt5ReadVerificationsTable).set({ report, startedAt: null, attemptId: null })
      .where(and(eq(mt5ReadVerificationsTable.deviceId, deviceId),
        eq(mt5ReadVerificationsTable.attemptId, attemptId)))
      .returning({ deviceId: mt5ReadVerificationsTable.deviceId });
    return Boolean(row);
  }

  async release(deviceId: string, attemptId: string): Promise<void> {
    await db.update(mt5ReadVerificationsTable).set({ startedAt: null, attemptId: null })
      .where(and(eq(mt5ReadVerificationsTable.deviceId, deviceId),
        eq(mt5ReadVerificationsTable.attemptId, attemptId)));
  }
}

/** Deliberately has no order capability and never accepts caller account/symbol selectors. */
export async function verifyNativeReads(
  deviceId: string,
  adapter: ReadVerificationAdapter,
  now: () => Date = () => new Date(),
): Promise<Mt5ReadVerificationReport> {
  const report: Mt5ReadVerificationReport = {
    deviceId, checkedAt: now(), reason: "health_unavailable",
    accountVerified: false, candlesVerified: false, candleCount: 0,
    latestCandleAt: null, latestClose: null, readOnly: true, liveEnabled: false,
    clockAligned: false, latestCandleAxiAt: null, latestCandleRomeAt: null,
  };
  const finish = () => ({ ...report, checkedAt: now() });
  try {
    if (!(await adapter.getStatus()).connected) return finish();
  } catch { return finish(); }
  report.reason = "account_unavailable";
  let account;
  try {
    account = await adapter.getAccountSnapshot();
  } catch {
    await adapter.recordDataReadFailure("account", "unavailable");
    return finish();
  }
  if (!account.externalAccountId || account.accountEnvironment !== "DEMO"
    || account.terminalType !== "MT5" || account.accountIdentityVerified !== true) {
    report.reason = "account_not_demo";
    await adapter.recordDataReadFailure("account", "malformed");
    return finish();
  }
  report.accountVerified = true;
  report.accountObservedAt = account.observedAt ?? null;
  await adapter.recordDataReadSuccess("account");
  if (adapter.getVerifiedQuote) {
    try {
      const quote = await adapter.getVerifiedQuote(account.externalAccountId, "US500");
      const age = now().getTime() - Date.parse(quote.timestamp);
      if (quote.accountId === account.externalAccountId && quote.terminalType === "MT5" &&
        quote.accountEnvironment === "DEMO" && quote.symbol === "US500" &&
        quote.provenance.source === "mt5-terminal" && Number.isFinite(age) && age >= -1000 && age <= 10_000) {
        report.quoteAt = quote.timestamp;
        report.brokerSymbol = quote.brokerSymbol;
        report.quoteSource = "mt5-terminal";
      }
    } catch {
      // Missing current ticks never erase or upgrade historical candle evidence.
    }
  }
  report.reason = "candles_unavailable";
  try {
    // Adapter verifies fresh account identity, exact broker symbol mapping and native-rate provenance.
    const candles = await adapter.getNativeCandles({
      accountId: account.externalAccountId, symbol: "US500", timeframe: "M1", count: 20,
    });
    if (!candles.length) {
      report.reason = "candles_empty";
      return finish();
    }
    const latest = candles[candles.length - 1]!;
    if (candles.some(candle => !Number.isFinite(Date.parse(candle.timestamp))
      || Date.parse(candle.timestamp) + 60_000 > now().getTime())) {
      return finish();
    }
    report.candlesVerified = true;
    report.clockAligned = true;
    report.candleCount = candles.length;
    report.latestCandleAt = latest.timestamp;
    report.latestCandleAxiAt = axiTimestamp(latest.timestamp);
    report.latestCandleRomeAt = romeTimestamp(latest.timestamp);
    report.latestClose = latest.close;
    report.reason = "verified";
  } catch {
    // Do not return native exception messages, which can include private account identifiers.
  }
  return finish();
}
