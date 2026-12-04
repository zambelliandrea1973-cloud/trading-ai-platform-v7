import { and, eq } from "drizzle-orm";
import { db, brokerConnectionsTable } from "@workspace/db";
import type { BertoMt4Execution } from "@workspace/api-zod";
import { getOwnerMt4Adapter } from "./broker/mt4-device";
import { unavailableMt4Report } from "./berto-mt4-report";
import { readMt4Connection } from "./mt4-connection-read";
import { logger } from "./logger";
import type { Mt4NativeStrategy } from "./berto-mt4-report";

async function readOwnedReport(userId: string, strategy: Mt4NativeStrategy): Promise<BertoMt4Execution> {
  const startedAt = performance.now();
  const mt4BridgeAdapter = await getOwnerMt4Adapter(userId);
  const report = await readMt4Connection(async () => {
    return db.select({ externalAccountId: brokerConnectionsTable.externalAccountId })
    .from(brokerConnectionsTable).where(and(
      eq(brokerConnectionsTable.clerkUserId, userId),
      eq(brokerConnectionsTable.provider, "axi"),
      eq(brokerConnectionsTable.venue, "mt4"),
      eq(brokerConnectionsTable.mode, "paper"),
    ));
  }, mt4BridgeAdapter, Date.now, strategy);
  // Closed codes only: never log provider payloads, account IDs or pairing data.
  logger.info({
    event: "mt4_native_read_check",
    durationMs: Math.round(performance.now() - startedAt),
    failureCode: report.diagnostics?.failureCode ?? null,
    bridge: report.diagnostics?.bridge ?? "UNKNOWN",
    account: report.diagnostics?.account ?? "NOT_CHECKED",
    market: report.diagnostics?.market ?? "NOT_CHECKED",
  }, "MT4 source verification completed");
  return report;
}

/** Explicit owner-triggered check that bypasses the dashboard polling cache. */
export function checkBertoMt4Report(userId: string, strategy: Mt4NativeStrategy = "BERTO_VARIANT_10_MT4") {
  reads.delete(JSON.stringify([userId, strategy]));
  return readOwnedReport(userId, strategy).catch(() => unavailableMt4Report("BRIDGE_UNAVAILABLE"));
}

// Separate per-owner read cache; never part of signal generation or execution.
const reads = new Map<string, { expiresAt: number; report: ReturnType<typeof readOwnedReport> }>();
export function getBertoMt4Report(userId: string, strategy: Mt4NativeStrategy = "BERTO_VARIANT_10_MT4") {
  const key = JSON.stringify([userId, strategy]);
  const cached = reads.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.report;
  if (reads.size >= 100) reads.delete(reads.keys().next().value!);
  const report = checkBertoMt4Report(userId, strategy);
  const entry = { expiresAt: Date.now() + 30_000, report };
  reads.set(key, entry);
  return report;
}
