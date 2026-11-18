import type { BotPerformanceRow, BotClosedRecord } from "./bot-performance-data";
import { periodBoundaries } from "./bot-performance-data";
import type {
  BotReportChannel,
  BotReportPeriod,
  BotReportRow,
  BotReportSummary,
} from "@/pages/bot-reports-view";

type DerivedReportRow = BotReportRow & {
  capitalBasis: number | null;
  offPeakPct: number | null;
  records: BotClosedRecord[];
};

export type BotReportNoticeCode =
  | "allChannels"
  | "demoSharedCapital"
  | "lifetimeStarts"
  | "partial"
  | "mt4Limit"
  | "currencyMismatch"
  | "capitalMissing";

type NoticeValues = { verified: number; total: number };
type NoticeTranslator = (code: BotReportNoticeCode, values?: NoticeValues) => string;

function sum(values: number[]) {
  return values.reduce((total, value) => total + value, 0);
}

function sameCurrency(rows: DerivedReportRow[]) {
  const currencies = new Set(rows.map((row) => row.currency).filter((value): value is string => !!value));
  return currencies.size === 1 && rows.every((row) => row.currency != null);
}

function reportStart(
  row: BotPerformanceRow,
  period: BotReportPeriod,
  now: number,
): number | null {
  if (period === "LIFETIME") {
    const first = row.historyRecords[0]?.at;
    return first ? Date.parse(first) : null;
  }
  const boundaries = periodBoundaries(now);
  return period === "MONTH" ? boundaries.month : boundaries.year;
}

function deriveRow(
  row: BotPerformanceRow,
  period: BotReportPeriod,
  now: number,
): DerivedReportRow {
  const historyState = row.historyComplete
    ? "complete"
    : row.historyNote === "unavailable" || row.historyNote == null
      ? "unavailable"
      : "incomplete";
  const periodStartMs = reportStart(row, period, now);
  const periodStart = periodStartMs == null ? null : new Date(periodStartMs).toISOString();
  const periodEnd = new Date(now).toISOString();
  const capital = row.currency != null && row.initialCapital != null &&
    Number.isFinite(row.initialCapital) && row.initialCapital > 0
    ? row.initialCapital
    : null;

  const base: DerivedReportRow = {
    key: row.key,
    name: row.name,
    symbol: row.symbol,
    channel: row.channel as Exclude<BotReportChannel, "ALL">,
    platform: row.platform,
    currency: row.currency,
    historyState,
    periodStart,
    periodEnd,
    tradeCount: null,
    winRatePct: null,
    returnPct: null,
    netPnl: null,
    averageTradePct: null,
    averageWinPct: null,
    averageLossPct: null,
    maxLossPct: null,
    maxDrawdownPct: null,
    maxDrawdownAt: null,
    averageTradePnl: null,
    averageWinPnl: null,
    averageLossPnl: null,
    maxLossPnl: null,
    maxDrawdownPnl: null,
    capitalBasis: capital,
    offPeakPct: null,
    records: [],
  };

  if (!row.historyComplete || periodStartMs == null) {
    return row.historyComplete && period === "LIFETIME"
      ? { ...base, tradeCount: 0, netPnl: 0, maxDrawdownPnl: null }
      : base;
  }

  const records = row.historyRecords
    .filter((record) => record.at && Number.isFinite(Date.parse(record.at)) &&
      record.netProfit != null && Number.isFinite(record.netProfit))
    .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
  const periodRecords = records.filter((record) => {
    const at = Date.parse(record.at!);
    return at >= periodStartMs && at <= now;
  });

  let baseCapital = capital;
  if (baseCapital != null && period !== "LIFETIME") {
    baseCapital += sum(records
      .filter((record) => Date.parse(record.at!) < periodStartMs)
      .map((record) => record.netProfit!));
    if (!Number.isFinite(baseCapital) || baseCapital <= 0) baseCapital = null;
  }

  const pnls = periodRecords.map((record) => record.netProfit!);
  const totalPnl = sum(pnls);
  const wins = pnls.filter((pnl) => pnl > 0);
  const losses = pnls.filter((pnl) => pnl < 0);
  const average = (values: number[]) => values.length ? sum(values) / values.length : null;
  const averageTradePnl = average(pnls);
  const averageWinPnl = average(wins);
  const averageLossPnl = average(losses);
  const maxLossPnl = losses.length ? Math.min(...losses) : null;

  let running = 0;
  let peak = 0;
  let maxDrawdownPnl = 0;
  let maxDrawdownPct: number | null = baseCapital == null ? null : 0;
  let maxDrawdownAt: string | null = null;
  let offPeakPct: number | null = baseCapital == null ? null : 0;
  for (const record of periodRecords) {
    running += record.netProfit!;
    if (running > peak) peak = running;
    const drawdown = running - peak;
    const peakCapital = baseCapital == null ? null : baseCapital + peak;
    const drawdownPct = peakCapital != null && peakCapital > 0
      ? drawdown / peakCapital * 100
      : null;
    if (drawdown < maxDrawdownPnl) {
      maxDrawdownPnl = drawdown;
      maxDrawdownPct = drawdownPct;
      maxDrawdownAt = record.at;
    }
  }
  if (baseCapital != null) {
    const peakCapital = baseCapital + peak;
    offPeakPct = peakCapital > 0 ? (running - peak) / peakCapital * 100 : null;
  }

  const hasLifetimeTrades = period !== "LIFETIME" || periodRecords.length > 0;
  const denominator = baseCapital;
  return {
    ...base,
    periodStart,
    tradeCount: periodRecords.length,
    winRatePct: periodRecords.length ? wins.length / periodRecords.length * 100 : null,
    returnPct: hasLifetimeTrades && denominator != null ? totalPnl / denominator * 100 : null,
    netPnl: row.currency == null ? null : totalPnl,
    averageTradePct: averageTradePnl == null || denominator == null ? null : averageTradePnl / denominator * 100,
    averageWinPct: averageWinPnl == null || denominator == null ? null : averageWinPnl / denominator * 100,
    averageLossPct: averageLossPnl == null || denominator == null ? null : averageLossPnl / denominator * 100,
    maxLossPct: maxLossPnl == null || denominator == null ? null : maxLossPnl / denominator * 100,
    maxDrawdownPct,
    maxDrawdownAt,
    averageTradePnl: row.currency == null ? null : averageTradePnl,
    averageWinPnl: row.currency == null ? null : averageWinPnl,
    averageLossPnl: row.currency == null ? null : averageLossPnl,
    maxLossPnl: row.currency == null ? null : maxLossPnl,
    maxDrawdownPnl: row.currency == null ? null : maxDrawdownPnl,
    capitalBasis: denominator,
    records,
    offPeakPct,
  };
}

function aggregatePaperDrawdown(
  rows: DerivedReportRow[],
  period: BotReportPeriod,
  now: number,
) {
  if (period === "LIFETIME" || !rows.length || rows.some((row) => row.capitalBasis == null)) {
    return { maxDrawdownPct: null, maxDrawdownAt: null, offPeakPct: null };
  }
  const eventTimes = new Map<number, number>();
  for (const row of rows) {
    const start = row.periodStart ? Date.parse(row.periodStart) : Number.NaN;
    if (!Number.isFinite(start)) return { maxDrawdownPct: null, maxDrawdownAt: null, offPeakPct: null };
    for (const record of row.records) {
      const at = Date.parse(record.at!);
      if (at >= start && at <= now) eventTimes.set(at, (eventTimes.get(at) ?? 0) + record.netProfit!);
    }
  }
  const openingCapital = sum(rows.map((row) => row.capitalBasis!));
  if (openingCapital <= 0) return { maxDrawdownPct: null, maxDrawdownAt: null, offPeakPct: null };
  let running = 0;
  let peak = 0;
  let worstPct = 0;
  let worstAt: string | null = null;
  for (const [at, pnl] of [...eventTimes.entries()].sort((a, b) => a[0] - b[0])) {
    running += pnl;
    if (running > peak) peak = running;
    const peakCapital = openingCapital + peak;
    const drawdownPct = peakCapital > 0 ? (running - peak) / peakCapital * 100 : null;
    if (drawdownPct != null && drawdownPct < worstPct) {
      worstPct = drawdownPct;
      worstAt = new Date(at).toISOString();
    }
  }
  const peakCapital = openingCapital + peak;
  return {
    maxDrawdownPct: worstAt ? worstPct : 0,
    maxDrawdownAt: worstAt,
    offPeakPct: peakCapital > 0 ? (running - peak) / peakCapital * 100 : null,
  };
}

export function buildBotReportData(
  sourceRows: BotPerformanceRow[],
  period: BotReportPeriod,
  channel: BotReportChannel,
  now = Date.now(),
  translateNotice?: NoticeTranslator,
): { rows: BotReportRow[]; summary: BotReportSummary } {
  const allRows = sourceRows.map((row) => deriveRow(row, period, now));
  const rows = channel === "ALL" ? allRows : allRows.filter((row) => row.channel === channel);
  const verified = rows.filter((row) => row.historyState === "complete");
  const currenciesMatch = sameCurrency(verified);
  const eligiblePnl = verified.map((row) => row.netPnl).filter((value): value is number => value != null);
  const canSumPnl = channel !== "ALL" && verified.length > 0 &&
    eligiblePnl.length === verified.length && currenciesMatch;
  const netPnl = canSumPnl ? sum(eligiblePnl) : null;
  const closedTrades = verified.length > 0 && verified.every((row) => row.tradeCount != null)
    ? sum(verified.map((row) => row.tradeCount!))
    : null;

  let returnPct: number | null = null;
  let maxDrawdownPct: number | null = null;
  let maxDrawdownAt: string | null = null;
  let offPeakPct: number | null = null;
  if (channel !== "ALL" && verified.length === 1) {
    returnPct = verified[0].returnPct;
    maxDrawdownPct = verified[0].maxDrawdownPct;
    maxDrawdownAt = verified[0].maxDrawdownAt;
    offPeakPct = verified[0].offPeakPct;
  } else if (channel === "PAPER" && period !== "LIFETIME" && verified.length > 1 &&
      currenciesMatch && verified.every((row) => row.capitalBasis != null && row.returnPct != null)) {
    const capital = sum(verified.map((row) => (row as DerivedReportRow).capitalBasis!));
    if (capital > 0 && netPnl != null) returnPct = netPnl / capital * 100;
    const drawdown = aggregatePaperDrawdown(verified as DerivedReportRow[], period, now);
    maxDrawdownPct = drawdown.maxDrawdownPct;
    maxDrawdownAt = drawdown.maxDrawdownAt;
    offPeakPct = drawdown.offPeakPct;
  }

  const notes: Array<{ code: BotReportNoticeCode; values?: NoticeValues }> = [];
  if (channel === "ALL") {
    notes.push({ code: "allChannels" });
  } else if (channel === "AXI_DEMO" && verified.length > 1) {
    notes.push({ code: "demoSharedCapital" });
  } else if (channel === "PAPER" && period === "LIFETIME" && verified.length > 1) {
    notes.push({ code: "lifetimeStarts" });
  }
  const incompleteCount = rows.filter((row) => row.historyState !== "complete").length;
  if (incompleteCount > 0) {
    notes.push({ code: "partial", values: { verified: verified.length, total: rows.length } });
  }
  if (channel === "AXI_DEMO" && rows.some((row) => row.key === "BERTO-10-AXI-MT4")) {
    notes.push({ code: "mt4Limit" });
  }
  if (channel !== "ALL" && verified.length > 0 && !currenciesMatch) {
    notes.push({ code: "currencyMismatch" });
  }
  if (channel !== "ALL" && verified.some((row) => row.returnPct == null) && returnPct == null) {
    notes.push({ code: "capitalMissing" });
  }
  if (channel === "PAPER" && period === "LIFETIME" && verified.length > 1) {
    maxDrawdownPct = null;
    maxDrawdownAt = null;
    offPeakPct = null;
  }

  return {
    rows,
    summary: {
      verifiedBotCount: rows.filter((row) => row.historyState !== "unavailable").length,
      completeHistoryCount: verified.length,
      closedTrades,
      netPnl,
      currency: canSumPnl ? verified[0].currency : null,
      returnPct,
      maxDrawdownPct,
      maxDrawdownAt,
      offPeakPct,
      notice: notes.length
        ? notes.map(({ code, values }) => translateNotice?.(code, values) ?? code).join(" ")
        : null,
    },
  };
}
