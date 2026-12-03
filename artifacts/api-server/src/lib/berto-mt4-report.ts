import type { BertoMt4Execution } from "@workspace/api-zod";
import type { AccountSnapshot, NormalizedHistoryEntry, NormalizedPosition } from "./broker/contract";

// Matches the existing v1.20 EA; this reader has no execution capability.
export const MT4_BOT_MAGIC = {
  BERTO_VARIANT_10_MT4: 260947,
  BERTO_VARIANT_11_MT4: 260948,
} as const;
export type Mt4NativeStrategy = keyof typeof MT4_BOT_MAGIC;
const TTL = 30_000;
type Identity = { magic?: number; comment?: string };
type Reader = {
  getAccountSnapshot(): Promise<AccountSnapshot>;
  getPositions(): Promise<NormalizedPosition[]>;
  getHistory(): Promise<NormalizedHistoryEntry[]>;
};
export const unavailableMt4Report = (reason: BertoMt4Execution["reason"]): BertoMt4Execution => ({
  status: "UNAVAILABLE", reason, observedAt: null, currency: null,
  openPositions: null, closedTrades: null, netProfit: null, trades: [],
});
const attributed = (row: Identity, strategy: Mt4NativeStrategy) =>
  row.magic === MT4_BOT_MAGIC[strategy] && /^(RS|RR) /.test(row.comment ?? "");
const identified = (row: Identity) =>
  Number.isSafeInteger(row.magic) && typeof row.comment === "string";

/** Read only after the caller resolves exactly one owned MT4 DEMO connection. */
export async function readBertoMt4Report(
  expectedAccount: string, reader: Reader, now: () => number = Date.now,
  strategy: Mt4NativeStrategy = "BERTO_VARIANT_10_MT4",
): Promise<BertoMt4Execution> {
  const freshIdentity = (account: AccountSnapshot) => {
    const age = now() - Date.parse(account.observedAt ?? "");
    return account.externalAccountId === expectedAccount &&
      account.accountIdentityVerified === true && account.accountEnvironment === "DEMO" &&
      account.terminalType === "MT4" && !!account.currency && age >= -1000 && age <= TTL;
  };
  try {
    const before = await reader.getAccountSnapshot();
    if (!freshIdentity(before)) return unavailableMt4Report("IDENTITY_UNVERIFIED");
    const [positions, history] = await Promise.all([reader.getPositions(), reader.getHistory()]);
    const after = await reader.getAccountSnapshot();
    // Detect account switches while the reads were running; do not mix accounts.
    if (!freshIdentity(before) || !freshIdentity(after) || after.currency !== before.currency) {
      return unavailableMt4Report("IDENTITY_UNVERIFIED");
    }
    if ([...positions, ...history].some(row => !identified(row))) {
      return unavailableMt4Report("ATTRIBUTION_MISSING");
    }
    const ownHistory = history.filter(row => attributed(row, strategy) && row.status === "closed");
    if (new Set(ownHistory.map(row => row.externalId)).size !== ownHistory.length ||
        ownHistory.some(row => !row.closedAt || !Number.isFinite(row.closePrice) ||
          (row.currency !== undefined && row.currency !== after.currency))) {
      return unavailableMt4Report("BRIDGE_UNAVAILABLE");
    }
    const net = (row: NormalizedHistoryEntry) =>
      [row.profit, row.commission, row.swap].every(Number.isFinite)
        ? row.profit! + row.commission! + row.swap! : null;
    const trades = ownHistory.map(row => ({
      ticket: row.externalId, symbol: row.symbol, side: row.side, volume: row.volume,
      openPrice: row.openPrice, closePrice: row.closePrice!, openedAt: row.openedAt,
      closedAt: row.closedAt!, netProfit: net(row),
    })).sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));
    const costsComplete = trades.every(row => row.netProfit !== null);
    return {
      status: "READY", reason: costsComplete ? "VERIFIED" : "COSTS_MISSING",
      observedAt: after.observedAt!, currency: after.currency,
      openPositions: positions.filter(row => attributed(row, strategy)).length, closedTrades: trades.length,
      netProfit: costsComplete ? trades.reduce((sum, row) => sum + row.netProfit!, 0) : null,
      trades: trades.slice(0, 100),
    };
  } catch {
    // No cached balances, PAPER fallback, or broker error payloads.
    return unavailableMt4Report("BRIDGE_UNAVAILABLE");
  }
}
