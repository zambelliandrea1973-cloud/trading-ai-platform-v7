import { and, eq } from "drizzle-orm";
import { db, brokerConnectionsTable } from "@workspace/db";
import { mt4BridgeAdapter } from "./broker/mt4-bridge-adapter";
import { readBertoMt4Report, unavailableMt4Report } from "./berto-mt4-report";

async function readOwnedReport(userId: string) {
  const connections = await db.select({ externalAccountId: brokerConnectionsTable.externalAccountId })
    .from(brokerConnectionsTable).where(and(
      eq(brokerConnectionsTable.clerkUserId, userId),
      eq(brokerConnectionsTable.provider, "axi"),
      eq(brokerConnectionsTable.venue, "mt4"),
      eq(brokerConnectionsTable.mode, "paper"),
    ));
  if (connections.length !== 1 || !connections[0].externalAccountId?.trim()) {
    return unavailableMt4Report("ACCOUNT_NOT_LINKED");
  }
  const status = await mt4BridgeAdapter.getStatus();
  if (!status.connected) return unavailableMt4Report("BRIDGE_UNAVAILABLE");
  return readBertoMt4Report(connections[0].externalAccountId.trim(), mt4BridgeAdapter);
}

// Separate per-owner read cache; never part of signal generation or execution.
const reads = new Map<string, { expiresAt: number; report: ReturnType<typeof readOwnedReport> }>();
export function getBertoMt4Report(userId: string) {
  const cached = reads.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.report;
  if (reads.size >= 100) reads.delete(reads.keys().next().value!);
  const report = readOwnedReport(userId).catch(() => unavailableMt4Report("BRIDGE_UNAVAILABLE"));
  const entry = { expiresAt: Date.now() + 30_000, report };
  reads.set(userId, entry);
  return report;
}
