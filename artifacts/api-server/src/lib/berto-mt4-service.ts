import { and, eq } from "drizzle-orm";
import { db, brokerConnectionsTable } from "@workspace/db";
import type { BertoMt4Execution } from "@workspace/api-zod";
import { getOwnerMt4Adapter } from "./broker/mt4-device";
import { readBertoMt4Report, unavailableMt4Report } from "./berto-mt4-report";
import { verifyMt4ReadSource } from "./mt4-read-diagnostics";
import type { Mt4NativeStrategy } from "./berto-mt4-report";

async function readOwnedReport(userId: string, strategy: Mt4NativeStrategy): Promise<BertoMt4Execution> {
  let connections: Array<{ externalAccountId: string | null }> = [];
  const mt4BridgeAdapter = await getOwnerMt4Adapter(userId);
  const diagnostics = await verifyMt4ReadSource(async () => {
    connections = await db.select({ externalAccountId: brokerConnectionsTable.externalAccountId })
    .from(brokerConnectionsTable).where(and(
      eq(brokerConnectionsTable.clerkUserId, userId),
      eq(brokerConnectionsTable.provider, "axi"),
      eq(brokerConnectionsTable.venue, "mt4"),
      eq(brokerConnectionsTable.mode, "paper"),
    ));
    return connections;
  }, mt4BridgeAdapter);
  if (diagnostics.mapping !== "LINKED") {
    return { ...unavailableMt4Report(diagnostics.mapping === "UNAVAILABLE"
      ? "SERVICE_UNAVAILABLE" : "ACCOUNT_NOT_LINKED"), diagnostics };
  }
  if (diagnostics.bridge !== "CONNECTED") return { ...unavailableMt4Report("BRIDGE_UNAVAILABLE"), diagnostics };
  const report = await readBertoMt4Report(connections[0].externalAccountId!.trim(), mt4BridgeAdapter, Date.now, strategy);
  return { ...report, diagnostics };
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
