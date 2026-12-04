import type {
  Andrea10Report,
  Andrea9Report,
  BertoSimulationComparison,
} from "@workspace/api-client-react";
import type { BotDetailPoint } from "./bot-detail-panel";

export type BotPerformanceChannel = "AXI_DEMO" | "PAPER";
export type BotPerformanceState = "active" | "paused" | "notStarted" | "unverified" | "unavailable";
export type BotConnectionState = "connected" | "fresh" | "waiting" | "unavailable";

export type BotPerformanceRow = {
  key: string;
  name: string;
  symbol: string;
  channel: BotPerformanceChannel;
  platform: "MT4" | "MT5" | null;
  dataSource: "MT4" | "MT5" | null;
  state: BotPerformanceState;
  connection: BotConnectionState;
  openPositions: number | null;
  closedTrades: number | null;
  openPnl: number | null;
  currency: string | null;
  monthPnl: number | null;
  yearPnl: number | null;
  monthReturnPct?: number | null;
  yearReturnPct?: number | null;
  historyComplete: boolean;
  historyNote: "incomplete" | "mt4Limited" | "mt4Aggregates" | "unavailable" | null;
  historyRecords: BotClosedRecord[];
  curve: BotDetailPoint[];
  initialCapital: number | null;
  equity: number | null;
  totalPnl: number | null;
  lastUpdatedAt: string | null;
};

export type BotClosedRecord = { id?: string; at: string | null; netProfit: number | null };

function romeMidnight(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [year, month, day] = date.split("-").map(Number);
  const wallTime = Date.UTC(year, month - 1, day);
  let utcTime = wallTime;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const zone = new Intl.DateTimeFormat("en", {
      timeZone: "Europe/Rome",
      timeZoneName: "shortOffset",
    }).formatToParts(new Date(utcTime)).find((part) => part.type === "timeZoneName")?.value ?? "GMT";
    const offset = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(zone);
    const minutes = offset
      ? (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * (offset[1] === "-" ? -1 : 1)
      : 0;
    utcTime = wallTime - minutes * 60_000;
  }
  return utcTime;
}

export function periodBoundaries(now: number) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(now));
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  return {
    month: romeMidnight(`${year}-${String(month).padStart(2, "0")}-01`),
    year: romeMidnight(`${year}-01-01`),
  };
}

export function summarizeClosedRecords(
  records: BotClosedRecord[],
  expectedCount: number | null,
  now: number,
  forceUnavailable = false,
): Pick<BotPerformanceRow, "monthPnl" | "yearPnl" | "historyComplete" | "historyNote" | "historyRecords" | "curve"> {
  if (forceUnavailable || expectedCount == null || expectedCount < 0) {
    return { monthPnl: null, yearPnl: null, historyComplete: false, historyNote: "unavailable", historyRecords: [], curve: [] };
  }
  const valid = records.length === expectedCount &&
    records.every((record) => record.at && Number.isFinite(Date.parse(record.at)) &&
      record.netProfit != null && Number.isFinite(record.netProfit)) &&
    new Set(records.map((record) => record.id).filter(Boolean)).size === records.length;
  if (!valid) {
    return { monthPnl: null, yearPnl: null, historyComplete: false, historyNote: "incomplete", historyRecords: [], curve: [] };
  }

  const boundaries = periodBoundaries(now);
  if (boundaries.month == null || boundaries.year == null) {
    return { monthPnl: null, yearPnl: null, historyComplete: false, historyNote: "unavailable", historyRecords: [], curve: [] };
  }
  const chronological = [...records].sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
  let running = 0;
  const curve = chronological.map((record) => {
    running += record.netProfit!;
    return { at: record.at!, netProfit: running };
  });
  const monthPnl = records.reduce((sum, record) =>
    Date.parse(record.at!) >= boundaries.month! ? sum + record.netProfit! : sum, 0);
  const yearPnl = records.reduce((sum, record) =>
    Date.parse(record.at!) >= boundaries.year! ? sum + record.netProfit! : sum, 0);
  return { monthPnl, yearPnl, historyComplete: true, historyNote: null, historyRecords: chronological, curve };
}

function statusFromEnabled(enabled: boolean | null | undefined, started: boolean): BotPerformanceState {
  if (enabled == null) return "unavailable";
  if (enabled) return "active";
  return started ? "paused" : "notStarted";
}

function connectionFromTimestamp(
  value: string | null | undefined,
  now: number,
  freshMs: number,
  verified = true,
): BotConnectionState {
  const at = value ? Date.parse(value) : Number.NaN;
  if (!verified || !Number.isFinite(at)) return "unavailable";
  const age = now - at;
  if (age < -1_000) return "waiting";
  return age <= freshMs ? "connected" : "waiting";
}

function feedFromHealth(
  health: { lastVerifiedAt?: string | null; cause?: string | null } | null | undefined,
  now: number,
): BotConnectionState {
  if (!health?.lastVerifiedAt || health.cause) return "waiting";
  const age = now - Date.parse(health.lastVerifiedAt);
  return Number.isFinite(age) && age >= -1_000 && age <= 15 * 60_000 ? "fresh" : "waiting";
}

function currentTimestamp(value: string | null | undefined, now: number, ttl: number) {
  return connectionFromTimestamp(value, now, ttl) === "connected";
}

function unavailableRow(
  key: string,
  name: string,
  symbol: string,
  channel: BotPerformanceChannel,
  platform: "MT4" | "MT5" | null = null,
  dataSource: "MT4" | "MT5" | null = null,
): BotPerformanceRow {
  return {
    key, name, symbol, channel, platform, dataSource,
    state: "unavailable", connection: "unavailable",
    openPositions: null, closedTrades: null, openPnl: null, currency: null,
    monthPnl: null, yearPnl: null, historyComplete: false, historyNote: "unavailable", historyRecords: [], curve: [],
    monthReturnPct: null, yearReturnPct: null,
    initialCapital: null, equity: null, totalPnl: null, lastUpdatedAt: null,
  };
}

function closedDemoOrderRecords(
  orders: BertoSimulationComparison["native"]["orders"],
): BotClosedRecord[] {
  return orders.filter((order) => order.status === "CLOSED").map((order) => {
    const closeTimes = order.fills.map((fill) => fill.at).filter(Boolean).sort();
    return { id: order.id, at: closeTimes.at(-1) ?? null, netProfit: order.netProfit };
  });
}

function simulationRecords(
  trades: BertoSimulationComparison["simulations"][number]["trades"],
): BotClosedRecord[] {
  return trades.map((trade) => ({ id: trade.id, at: trade.closedAt, netProfit: trade.netProfit }));
}

function andrea10Records(report: Andrea10Report | undefined, mode: "SIMULATION" | "DEMO"): BotClosedRecord[] {
  return (report?.trades ?? []).filter((trade) => trade.mode === mode && trade.status.toUpperCase() === "CLOSED")
    .map((trade) => ({ id: trade.id, at: trade.closedAt ?? null, netProfit: trade.netProfit ?? null }));
}

function andrea9Records(report: Andrea9Report | undefined): BotClosedRecord[] {
  return (report?.events ?? []).filter((event) => event.type.toUpperCase() === "CLOSE").map((event) => {
    const pnl = event.detail.netProfit;
    return {
      id: event.id,
      at: event.at,
      netProfit: typeof pnl === "number" && Number.isFinite(pnl) ? pnl : null,
    };
  });
}

function simulationRow(
  item: BertoSimulationComparison["simulations"][number] | undefined,
  number: number,
  now: number,
): BotPerformanceRow {
  const started = !!item?.startedAt;
  const positions = item?.positions.filter((position) => position.status === "OPEN").length ?? null;
  const markCurrent = positions === 0 || currentTimestamp(item?.dataHealth?.lastVerifiedAt, now, 10_000);
  const records = item ? simulationRecords(item.trades) : [];
  return {
    key: `BERTO-${number}-PAPER`,
    name: `BERTO ${number}`,
    symbol: item?.symbol ?? "—",
    channel: "PAPER",
    platform: null,
    dataSource: number === 11 ? "MT4" : null,
    state: statusFromEnabled(item ? item.enabled : null, started),
    connection: item ? feedFromHealth(item.dataHealth, now) : "unavailable",
    openPositions: positions,
    closedTrades: item?.closedTrades ?? null,
    openPnl: markCurrent && item?.equity != null && item.balance != null ? item.equity - item.balance : null,
    currency: item?.currency ?? null,
    ...summarizeClosedRecords(records, item?.closedTrades ?? null, now),
    initialCapital: item?.initialCapital ?? null,
    equity: markCurrent ? item?.equity ?? null : null,
    totalPnl: item?.netProfit ?? null,
    lastUpdatedAt: item?.lastCycleAt ?? null,
  };
}

export function buildBotPerformanceRows({
  comparison,
  andrea9,
  andrea10Demo,
  andrea10Paper,
  now = Date.now(),
}: {
  comparison?: BertoSimulationComparison;
  andrea9?: Andrea9Report;
  andrea10Demo?: Andrea10Report;
  andrea10Paper?: Andrea10Report;
  now?: number;
}): BotPerformanceRow[] {
  const rows: BotPerformanceRow[] = [];
  const simulationByNumber = new Map((comparison?.simulations ?? []).map((item) => [item.number, item]));
  const appendDemo = (
    name: string,
    key: string,
    report: BertoSimulationComparison["native"] | undefined,
    metrics: BertoSimulationComparison["nativeMetrics"] | undefined,
    symbol: string,
    readAt: string | null | undefined,
  ) => {
    const positionMetrics = report?.positionMetrics;
    const positionsCurrent = positionMetrics?.status === "READY" &&
      currentTimestamp(positionMetrics.observedAt, now, 15_000) &&
      (!positionMetrics.expiresAt || Date.parse(positionMetrics.expiresAt) > now);
    const records = report ? closedDemoOrderRecords(report.orders) : [];
    rows.push({
      key,
      name,
      symbol,
      channel: "AXI_DEMO",
      platform: "MT5",
      dataSource: null,
      state: statusFromEnabled(report?.enabled, !!report?.activatedAt),
      connection: connectionFromTimestamp(readAt ?? positionMetrics?.observedAt, now, 90_000,
        !!report && (positionMetrics?.status === "READY" || !!readAt)),
      openPositions: positionsCurrent ? positionMetrics.openPositions : null,
      closedTrades: metrics?.closedTrades ?? null,
      openPnl: positionsCurrent ? positionMetrics.openPnl : null,
      currency: report?.currency ?? null,
      ...summarizeClosedRecords(records, metrics?.closedTrades ?? null, now),
      // The native metric's initial balance belongs to the whole Axi account.
      initialCapital: null,
      equity: null,
      totalPnl: metrics?.netProfit ?? null,
      lastUpdatedAt: readAt ?? report?.lastCycleAt ?? null,
    });
  };

  {
    for (let number = 1; number <= 11; number += 1) {
      if (number === 1) {
        appendDemo("BERTO 1", "BERTO-1-AXI-MT5", comparison?.native, comparison?.nativeMetrics,
          "US500", comparison?.native.lastBrokerReadAt);
      }
      rows.push(simulationRow(simulationByNumber.get(number), number, now));
      if (number === 3) {
        appendDemo("BERTO 3", "BERTO-3-AXI-MT5", comparison?.berto3Demo?.report,
          comparison?.berto3Demo?.metrics, "DAX", comparison?.berto3Demo?.report.lastBrokerReadAt);
      }
      if (number === 10) {
        const mt4 = comparison?.mt4Execution;
        const mt4Current = mt4?.status === "READY" && currentTimestamp(mt4.observedAt, now, 30_000);
        rows.push(mt4 ? {
          key: "BERTO-10-AXI-MT4",
          name: "BERTO 10",
          symbol: "US500",
          channel: "AXI_DEMO",
          platform: "MT4",
          dataSource: null,
          state: "unverified",
          connection: connectionFromTimestamp(mt4.observedAt, now, 45_000, mt4.status === "READY"),
           openPositions: mt4Current ? mt4.openPositions : null,
          closedTrades: mt4.status === "READY" ? mt4.closedTrades : null,
          openPnl: null,
          currency: mt4.status === "READY" ? mt4.currency : null,
          ...summarizeClosedRecords([], null, now, true),
          monthPnl: mt4.status === "READY" && mt4.monthly.complete ? mt4.monthly.netProfit : null,
          yearPnl: mt4.status === "READY" && mt4.yearly.complete ? mt4.yearly.netProfit : null,
          historyNote: mt4.status === "READY" &&
            ((mt4.monthly.complete && mt4.monthly.netProfit != null) ||
              (mt4.yearly.complete && mt4.yearly.netProfit != null))
            ? "mt4Aggregates"
            : "mt4Limited",
          initialCapital: null,
          equity: null,
          totalPnl: null,
          lastUpdatedAt: mt4.observedAt,
        } : unavailableRow("BERTO-10-AXI-MT4", "BERTO 10", "US500", "AXI_DEMO", "MT4"));
      }
    }
  }

  if (andrea9) {
    const records = andrea9Records(andrea9);
    const markCurrent = !andrea9.position || currentTimestamp(andrea9.lastMarkedAt, now, 10_000);
    rows.push({
      key: "ANDREA9-PAPER",
      name: "ANDREA9",
      symbol: "US500 / USTECH",
      channel: "PAPER",
      platform: null,
      dataSource: "MT5",
      state: statusFromEnabled(andrea9.enabled, andrea9.phase !== "NOT_STARTED"),
      connection: feedFromHealth(andrea9.dataHealth, now),
      openPositions: andrea9.position ? 1 : 0,
      closedTrades: andrea9.closedTrades,
      openPnl: markCurrent ? andrea9.openPnl : null,
      currency: andrea9.currency,
      ...summarizeClosedRecords(records, andrea9.closedTrades, now),
      initialCapital: andrea9.initialCapital,
      equity: markCurrent ? andrea9.equity : null,
      totalPnl: andrea9.netProfit,
      lastUpdatedAt: andrea9.lastCycleAt,
    });
  } else {
    rows.push(unavailableRow("ANDREA9-PAPER", "ANDREA9", "US500 / USTECH", "PAPER", null, "MT5"));
  }

  const addAndrea10 = (
    report: Andrea10Report | undefined,
    mode: "SIMULATION" | "DEMO",
    name: string,
  ) => {
    const records = andrea10Records(report, mode);
    const rowKey = `ANDREA10-${mode}`;
    const isDemo = mode === "DEMO";
    const hasOpen = report?.trades.some((trade) => trade.mode === mode && trade.status.toUpperCase() === "OPEN");
    const markCurrent = !hasOpen || currentTimestamp(report?.marketObservedAt, now, 10_000);
    const connection = connectionFromTimestamp(
      report?.marketObservedAt ?? report?.lastCycleAt, now, 5 * 60_000, !!report,
    );
    rows.push({
      key: rowKey,
      name,
      symbol: "US500 / USTECH",
      channel: isDemo ? "AXI_DEMO" : "PAPER",
      platform: isDemo ? "MT5" : null,
      dataSource: isDemo ? null : "MT5",
      state: report ? statusFromEnabled(isDemo ? report.mode === "DEMO" : report.mode === "SIMULATION",
        report.mode !== "OFF" || report.closedTrades > 0) : "unavailable",
      connection: isDemo && connection === "connected" ? "fresh" : connection,
      openPositions: report?.trades.filter((trade) => trade.mode === mode && trade.status.toUpperCase() === "OPEN").length ?? null,
      closedTrades: report?.closedTrades ?? null,
      openPnl: !isDemo && markCurrent ? report?.openProfit ?? null : null,
      currency: null,
      ...summarizeClosedRecords(records, report?.closedTrades ?? null, now),
      initialCapital: !isDemo ? report?.initialCapital ?? null : null,
      equity: !isDemo && markCurrent ? report?.equity ?? null : null,
      totalPnl: report?.netProfit ?? null,
      lastUpdatedAt: report?.lastCycleAt ?? null,
    });
  };
  addAndrea10(andrea10Paper, "SIMULATION", "ANDREA10");
  addAndrea10(andrea10Demo, "DEMO", "ANDREA10");

  const fiveBrains = comparison?.fiveBrains;
  if (fiveBrains) {
    const records = simulationRecords(fiveBrains.trades);
    const markCurrent = !fiveBrains.position || currentTimestamp(fiveBrains.dataHealth?.lastVerifiedAt, now, 10_000);
    rows.push({
      key: "FIVE-BRAINS-PAPER",
      name: "FIVE BRAINS",
      symbol: "US500 / USTECH",
      channel: "PAPER",
      platform: null,
      dataSource: "MT5",
      state: statusFromEnabled(fiveBrains.enabled, !!fiveBrains.lastCycleAt),
      connection: feedFromHealth(fiveBrains.dataHealth, now),
      openPositions: fiveBrains.position ? 1 : 0,
      closedTrades: fiveBrains.closedTrades,
      openPnl: markCurrent ? fiveBrains.openPnl : null,
      currency: fiveBrains.currency,
      ...summarizeClosedRecords(records, fiveBrains.closedTrades, now),
      initialCapital: fiveBrains.initialCapital,
      equity: markCurrent ? fiveBrains.equity : null,
      totalPnl: fiveBrains.netProfit,
      lastUpdatedAt: fiveBrains.lastCycleAt,
    });
  } else {
    rows.push({
      key: "FIVE-BRAINS-PAPER",
      name: "FIVE BRAINS",
      symbol: "US500 / USTECH",
      channel: "PAPER",
      platform: null,
      dataSource: "MT5",
      state: "unavailable",
      connection: "unavailable",
      openPositions: null,
      closedTrades: null,
      openPnl: null,
      currency: null,
      ...summarizeClosedRecords([], null, now),
      initialCapital: null,
      equity: null,
      totalPnl: null,
      lastUpdatedAt: null,
    });
  }
  return rows.map((row) => {
    // Axi DEMO rows share an account; account capital is not an assigned bot denominator.
    // PAPER percentages require a complete ledger that reconciles to both P&L and equity.
    if (row.channel !== "PAPER" || !row.historyComplete ||
      !row.currency || !Number.isFinite(row.initialCapital) || row.initialCapital! <= 0 ||
      !Number.isFinite(row.totalPnl) || !Number.isFinite(row.equity) || !Number.isFinite(row.openPnl)) {
      return { ...row, monthReturnPct: null, yearReturnPct: null };
    }
    const realized = row.historyRecords.reduce((sum, trade) => sum + trade.netProfit!, 0);
    const expectedEquity = row.initialCapital! + row.totalPnl! + row.openPnl!;
    const tolerance = Math.max(0.01, Math.abs(expectedEquity) * 1e-8);
    if (Math.abs(realized - row.totalPnl!) > tolerance ||
      Math.abs(expectedEquity - row.equity!) > tolerance) {
      return { ...row, monthReturnPct: null, yearReturnPct: null };
    }
    const boundaries = periodBoundaries(now);
    const openingCapital = (boundary: number | null) => {
      if (boundary == null) return null;
      const priorPnl = row.historyRecords
        .filter((trade) => Date.parse(trade.at!) < boundary)
        .reduce((sum, trade) => sum + trade.netProfit!, 0);
      const capital = row.initialCapital! + priorPnl;
      return Number.isFinite(capital) && capital > 0 ? capital : null;
    };
    const monthCapital = openingCapital(boundaries.month);
    const yearCapital = openingCapital(boundaries.year);
    return {
      ...row,
      monthReturnPct: monthCapital == null || row.monthPnl == null ? null : row.monthPnl / monthCapital * 100,
      yearReturnPct: yearCapital == null || row.yearPnl == null ? null : row.yearPnl / yearCapital * 100,
    };
  });
}
