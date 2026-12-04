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
type HistoryWindow = {
  entries: NormalizedHistoryEntry[];
  complete: boolean;
  total: number | null;
};
type Reader = {
  getAccountSnapshot(): Promise<AccountSnapshot>;
  getPositions(): Promise<NormalizedPosition[]>;
  getHistoryWithCoverage(from?: string, to?: string): Promise<HistoryWindow>;
};

export const unavailableMt4Report = (reason: BertoMt4Execution["reason"]): BertoMt4Execution => ({
  status: "UNAVAILABLE", reason, observedAt: null, currency: null,
  openPositions: null, closedTrades: null, netProfit: null, trades: [],
  historyComplete: false,
  monthly: { complete: false, closedTrades: null, netProfit: null },
  yearly: { complete: false, closedTrades: null, netProfit: null },
});
const attributed = (row: Identity, strategy: Mt4NativeStrategy) =>
  row.magic === MT4_BOT_MAGIC[strategy] && /^(RS|RR) /.test(row.comment ?? "");
const identified = (row: Identity) =>
  Number.isSafeInteger(row.magic) && typeof row.comment === "string";

function romeMidnight(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [year, month, day] = date.split("-").map(Number);
  const wallTime = Date.UTC(year, month - 1, day);
  let utcTime = wallTime;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const zone = new Intl.DateTimeFormat("en", {
      timeZone: "Europe/Rome",
      timeZoneName: "shortOffset",
    }).formatToParts(new Date(utcTime)).find(part => part.type === "timeZoneName")?.value ?? "GMT";
    const offset = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(zone);
    const minutes = offset
      ? (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * (offset[1] === "-" ? -1 : 1)
      : 0;
    utcTime = wallTime - minutes * 60_000;
  }
  return utcTime;
}

function currentPeriodWindows(now: number) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(now));
  const year = Number(parts.find(part => part.type === "year")?.value);
  const month = Number(parts.find(part => part.type === "month")?.value);
  const end = new Date(now).toISOString();
  const monthStart = romeMidnight(`${year}-${String(month).padStart(2, "0")}-01`);
  const yearStart = romeMidnight(`${year}-01-01`);
  return {
    monthly: monthStart == null ? null : { from: new Date(monthStart).toISOString(), to: end },
    yearly: yearStart == null ? null : { from: new Date(yearStart).toISOString(), to: end },
  };
}

function validWindow(window: HistoryWindow): boolean {
  return window.complete && window.total !== null &&
    Number.isSafeInteger(window.total) && window.total === window.entries.length;
}

function validatedAttributedHistory(
  entries: NormalizedHistoryEntry[],
  strategy: Mt4NativeStrategy,
  currency: string,
): NormalizedHistoryEntry[] | null {
  if (entries.some(row => !identified(row))) return null;
  const own = entries.filter(row => attributed(row, strategy) && row.status === "closed");
  if (new Set(own.map(row => row.externalId)).size !== own.length ||
    own.some(row => !row.closedAt || !Number.isFinite(Date.parse(row.closedAt)) ||
      !Number.isFinite(row.closePrice) ||
      (row.currency !== undefined && row.currency !== currency))) return null;
  return own;
}

function cleanAttributedHistory(
  window: HistoryWindow,
  strategy: Mt4NativeStrategy,
  currency: string,
): NormalizedHistoryEntry[] | null {
  if (!validWindow(window)) return null;
  return validatedAttributedHistory(window.entries, strategy, currency);
}

function net(row: NormalizedHistoryEntry): number | null {
  return [row.profit, row.commission, row.swap].every(Number.isFinite)
    ? row.profit! + row.commission! + row.swap!
    : null;
}

function summarizePeriod(
  window: HistoryWindow,
  from: string | undefined,
  to: string,
  strategy: Mt4NativeStrategy,
  currency: string,
): BertoMt4Execution["monthly"] {
  const own = cleanAttributedHistory(window, strategy, currency);
  if (!own || !from) return { complete: false, closedTrades: null, netProfit: null };
  const start = Date.parse(from);
  const end = Date.parse(to);
  const periodTrades = own.filter(row => Date.parse(row.closedAt!) >= start &&
    Date.parse(row.closedAt!) < end);
  const values = periodTrades.map(net);
  return {
    complete: true,
    closedTrades: periodTrades.length,
    netProfit: values.every(value => value !== null)
      ? values.reduce<number>((sum, value) => sum + value!, 0)
      : null,
  };
}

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
    const windows = currentPeriodWindows(now());
    const [positions, allHistory, monthlyHistory, yearlyHistory] = await Promise.all([
      reader.getPositions(),
      reader.getHistoryWithCoverage(),
      windows.monthly
        ? reader.getHistoryWithCoverage(windows.monthly.from, windows.monthly.to)
        : Promise.resolve({ entries: [], complete: false, total: null }),
      windows.yearly
        ? reader.getHistoryWithCoverage(windows.yearly.from, windows.yearly.to)
        : Promise.resolve({ entries: [], complete: false, total: null }),
    ]);
    const after = await reader.getAccountSnapshot();
    // Detect account switches while the reads were running; do not mix accounts.
    if (!freshIdentity(before) || !freshIdentity(after) || after.currency !== before.currency) {
      return unavailableMt4Report("IDENTITY_UNVERIFIED");
    }
    const evidence = [
      ...positions,
      ...allHistory.entries,
      ...monthlyHistory.entries,
      ...yearlyHistory.entries,
    ];
    if (evidence.some(row => !identified(row))) {
      return unavailableMt4Report("ATTRIBUTION_MISSING");
    }
    const allOwnHistory = validatedAttributedHistory(allHistory.entries, strategy, after.currency);
    if (!allOwnHistory) return unavailableMt4Report("BRIDGE_UNAVAILABLE");
    const allHistoryComplete = validWindow(allHistory);
    const monthly = summarizePeriod(monthlyHistory, windows.monthly?.from, windows.monthly?.to ?? "",
      strategy, after.currency);
    const yearly = summarizePeriod(yearlyHistory, windows.yearly?.from, windows.yearly?.to ?? "",
      strategy, after.currency);
    const ownHistory = allOwnHistory;
    const trades = ownHistory.map(row => ({
      ticket: row.externalId, symbol: row.symbol, side: row.side, volume: row.volume,
      openPrice: row.openPrice, closePrice: row.closePrice!, openedAt: row.openedAt,
      closedAt: row.closedAt!, netProfit: net(row),
    })).sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));
    const costsComplete = trades.every(row => row.netProfit !== null);
    return {
      status: "READY",
      reason: !allHistoryComplete ? "HISTORY_INCOMPLETE" : costsComplete ? "VERIFIED" : "COSTS_MISSING",
      observedAt: after.observedAt!, currency: after.currency,
      openPositions: positions.filter(row => attributed(row, strategy)).length,
      closedTrades: allHistoryComplete ? ownHistory.length : null,
      netProfit: allHistoryComplete && costsComplete
        ? trades.reduce((sum, row) => sum + row.netProfit!, 0)
        : null,
      trades: trades.slice(0, 100),
      historyComplete: allHistoryComplete,
      monthly,
      yearly,
    };
  } catch {
    // No cached balances, PAPER fallback, or broker error payloads.
    return unavailableMt4Report("BRIDGE_UNAVAILABLE");
  }
}
