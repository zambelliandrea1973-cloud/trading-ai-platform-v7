import {
  createBertoDailyPlan,
  evaluateFirstTouch,
  type BertoLevelState,
  type BertoSessionKind,
  type PreviousUsSession,
  type BertoSettings,
  type QqqDailyCandle,
} from "./bertoGoldenSetup";
import type { NormalizedM1Candle } from "./broker/contract";
import type { FeedSnapshot } from "./fiveBrainsFeeds";
import {
  evaluateMasterDecision,
  type MasterDecisionInput,
  type SafetyContext,
} from "./masterDecisionEngine";
import { adaptFiveBrainsProposal, type BertoLearningContext } from "./berto-learning";
import {
  getNyseSession,
  nyseCalendarReadInfo,
} from "./nyseCalendar";

export const DEMO_STRATEGIES = {
  berto: "BERTO_GOLDEN_SETUP",
  fiveBrains: "FIVE_BRAINS_STRATEGY",
} as const;

export type StrategyDemoState = "WAIT" | "READY" | "DISABLED";
export type StrategyDemoEvaluationState = "WAIT" | "EVALUATED";

export interface StrategyDemoStatus {
  mode: "DEMO";
  liveEnabled: false;
  broker: { connected: boolean };
  strategies: Array<{
    strategyId: string;
    demoEnabled: boolean;
    state: StrategyDemoState;
    reason: string;
  }>;
}

export interface StrategyDemoEvaluation {
  strategyId: string;
  mode: "DEMO";
  liveEnabled: false;
  state: StrategyDemoEvaluationState;
  reason: string;
  result?: object;
}

export function buildStrategyDemoStatus(
  brokerConnected: boolean,
  entitlements: Record<string, boolean>,
): StrategyDemoStatus {
  const strategies = [
    {
      strategyId: DEMO_STRATEGIES.berto,
      waitReason: brokerConnected
        ? "MT5 is connected, but native historical M1 and the previous QQQ candle have not been verified. Berto remains in WAIT."
        : "MT5 bridge is disconnected; native historical M1 is unavailable.",
    },
    {
      strategyId: DEMO_STRATEGIES.fiveBrains,
      waitReason: "Brain inputs and external market/news data have not been verified. No simulated trade is active.",
    },
  ].map(({ strategyId, waitReason }) => {
    const demoEnabled = entitlements[strategyId] === true;
    return {
      strategyId,
      demoEnabled,
      state: !demoEnabled ? "DISABLED" as const : "WAIT" as const,
      reason: !demoEnabled
        ? "DEMO entitlement is not enabled for this strategy."
        : waitReason,
    };
  });
  return { mode: "DEMO", liveEnabled: false, broker: { connected: brokerConnected }, strategies };
}

export function waitForStrategy(
  strategyId: string,
  reason: string,
): StrategyDemoEvaluation {
  return { strategyId, mode: "DEMO", liveEnabled: false, state: "WAIT", reason };
}

export function evaluateBertoDemo(
  input: unknown,
  candles: NormalizedM1Candle[],
): StrategyDemoEvaluation {
  return evaluateBertoDemoCore(input, candles, false);
}

/** Internal verified-feed entry point. Public request routes use evaluateBertoDemo. */
export function evaluateVerifiedBertoDemo(
  input: unknown,
  candles: NormalizedM1Candle[],
): StrategyDemoEvaluation {
  return evaluateBertoDemoCore(input, candles, true);
}

function evaluateBertoDemoCore(
  input: unknown,
  candles: NormalizedM1Candle[],
  allowVerifiedProvenance: boolean,
): StrategyDemoEvaluation {
  const strategyId = DEMO_STRATEGIES.berto;
  if (!isRecord(input)) return waitForStrategy(strategyId, "Berto inputs are required.");
  const { accountId, symbol, from, to, sessionDate } = input;
  if (!nonEmptyString(accountId) || !nonEmptyString(symbol)) {
    return waitForStrategy(strategyId, "Select an explicit MT5 accountId and symbol.");
  }
  if (!isUtcIso(from) || !isUtcIso(to) || Date.parse(from) >= Date.parse(to)) {
    return waitForStrategy(strategyId, "Explicit valid UTC from/to bounds are required for historical M1.");
  }
  if (typeof sessionDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) {
    return waitForStrategy(strategyId, "An explicit sessionDate (YYYY-MM-DD, New York) is required.");
  }
  const calendar = getNyseSession(sessionDate);
  if (calendar.state !== "READY") return waitForStrategy(strategyId, calendar.reason);
  if (calendar.session.kind === "CLOSED") {
    return waitForStrategy(strategyId, `NYSE is closed on ${sessionDate}: ${calendar.session.reason ?? "closed day"}.`);
  }
  if (input.sessionKind !== undefined && input.sessionKind !== calendar.session.kind) {
    return waitForStrategy(strategyId, `sessionKind does not match the NYSE calendar (${calendar.session.kind}).`);
  }
  if (!Array.isArray(candles) || candles.length === 0) {
    return waitForStrategy(strategyId, "Native historical M1 candles are unavailable.");
  }

  const selected = candles.filter((candle) => candle.symbol === symbol);
  if (selected.length !== candles.length) {
    return waitForStrategy(strategyId, "M1 candle symbol does not match the selected symbol.");
  }
  const openIndex = selected.findIndex((candle) =>
    isNySessionOpen(candle.timestamp, sessionDate),
  );
  if (openIndex < 0) {
    return waitForStrategy(strategyId, "Historical M1 is incomplete: the New York 09:30 session-open candle is missing.");
  }
  const sessionCandles = selected.slice(openIndex);
  if (!hasCompleteM1Coverage(sessionCandles, to, sessionDate)) {
    return waitForStrategy(strategyId, "Historical M1 is incomplete: session candles must be continuous through the requested end.");
  }

  const qqq = readQqq(input.qqq);
  const previousSession = readPreviousSession(input.previousSession);
  if (!qqq || !isAllowedQqqProvenance(input.qqqProvenance, allowVerifiedProvenance)) {
    return waitForStrategy(strategyId, "A valid previous QQQ daily candle from verified Yahoo Finance, Stooq, or Alpha Vantage data is required.");
  }
  if (!previousSession || !isAllowedProvenance(input.previousSessionProvenance, "MT5_NATIVE_M1", "USER_SUPPLIED", allowVerifiedProvenance)) {
    return waitForStrategy(strategyId, "A complete previous US session with verified native M1 provenance is required.");
  }
  const sessionKind = readSessionKind(input.sessionKind);
  if (!sessionKind) return waitForStrategy(strategyId, "sessionKind must be REGULAR or HALF_DAY.");

  try {
    const plan = createBertoDailyPlan(qqq, sessionCandles[0]!.open, {
      previousSession,
      sessionKind,
      settings: isRecord(input.settings) ? input.settings as unknown as Partial<BertoSettings> : undefined,
    });
    if (!plan.active) {
      return waitForStrategy(strategyId, `Berto plan is inactive: ${plan.suspensionReason ?? "no valid levels"}.`);
    }

    let levelStates: BertoLevelState[] = plan.levels.map((level) => ({
      price: level.price,
      state: "ARMED",
    }));
    for (let index = 0; index < sessionCandles.length; index += 1) {
      const candle = sessionCandles[index]!;
      const previousClose = index > 0 ? sessionCandles[index - 1]!.close : candle.open;
      levelStates = levelStates.map((level) =>
        evaluateFirstTouch(
          level,
          { low: candle.low, high: candle.high, previousClose, at: candle.timestamp },
          plan.direction as "LONG" | "SHORT",
          sessionKind,
          isRecord(input.settings) ? input.settings as unknown as Partial<BertoSettings> : undefined,
        ),
      );
    }
    const pending = levelStates.some((level) => level.state === "PENDING_BREAKOUT");
    const result = {
      plan,
      touches: levelStates,
      source: {
        m1: "MT5_NATIVE_M1",
        qqq: provenanceSource(input.qqqProvenance),
        previousSession: provenanceSource(input.previousSessionProvenance),
        qqqVerifiedInvesting: provenanceSource(input.qqqProvenance) === "INVESTING_COM",
        qqqVerifiedProvider: provenanceSource(input.qqqProvenance),
      },
      calendar: nyseCalendarReadInfo(sessionDate),
      qqqDaily: isRecord(input.qqqDailyEvidence) ? input.qqqDailyEvidence : undefined,
      fillSimulation: {
        simulated: false,
        reason: "Historical spread and actual fill price are unavailable; no fill is simulated.",
      },
    };
    return {
      strategyId,
      mode: "DEMO",
      liveEnabled: false,
      state: pending ? "WAIT" : "EVALUATED",
      reason: pending
        ? "A historical touch proposed a breakout, but spread and actual fill price are missing; evaluation is waiting."
        : "Berto plan and native M1 touches evaluated; no order or simulated fill was created.",
      result,
    };
  } catch (error) {
    return waitForStrategy(
      strategyId,
      error instanceof Error ? `Berto evaluation unavailable: ${error.message}` : "Berto evaluation inputs are invalid.",
    );
  }
}

function isAllowedQqqProvenance(value: unknown, allowVerified: boolean): boolean {
  if (value === "USER_SUPPLIED") return true;
  if (!allowVerified || !isRecord(value) || value.verified !== true
    || !nonEmptyString(value.provider) || !nonEmptyString(value.sourceId)
    || !nonEmptyString(value.evidence)) return false;
  return ["YAHOO_FINANCE", "STOOQ", "ALPHA_VANTAGE", "INVESTING_COM"].includes(String(value.source));
}

export function evaluateFiveBrainsDemo(
  input: unknown,
  bertoLearning?: BertoLearningContext,
): StrategyDemoEvaluation {
  const strategyId = DEMO_STRATEGIES.fiveBrains;
  if (!isRecord(input)) return waitForStrategy(strategyId, "Five Brains inputs are required.");
  const horizon = input.horizon;
  if (!["intraday", "swing", "position"].includes(String(horizon))) {
    return waitForStrategy(strategyId, "An explicit valid horizon is required.");
  }
  const technical = readSignal(input.technical);
  const macroNews = readSignal(input.macroNews);
  const safety = readSafety(input.safety);
  if (!technical || !macroNews || !safety) {
    return waitForStrategy(strategyId, "Explicit validated technical, macroNews, and safety inputs are required; brain scores are never invented.");
  }
  const market = readMarket(input.market);
  if (!market) {
    return waitForStrategy(strategyId, "Explicit market inputs (symbol, observedAt, positive price) are required.");
  }

  const masterInput: MasterDecisionInput = {
    horizon: horizon as MasterDecisionInput["horizon"],
    technical,
    macroNews,
    safety,
    fundamentals: isRecord(input.fundamentals)
      ? input.fundamentals as unknown as MasterDecisionInput["fundamentals"]
      : undefined,
    statistical: isRecord(input.statistical)
      ? input.statistical as unknown as MasterDecisionInput["statistical"]
      : undefined,
  };
  const baselineProposal = evaluateMasterDecision(masterInput);
  const adapted = bertoLearning
    ? adaptFiveBrainsProposal(baselineProposal, bertoLearning)
    : { proposal: baselineProposal, adaptation: null };
  const proposal = adapted.proposal;
  return {
    strategyId,
    mode: "DEMO",
    liveEnabled: false,
    state: "EVALUATED",
    reason: "Decision proposal evaluated from supplied inputs; this is not a broker order or confirmed fill.",
    result: {
      proposal,
      baselineProposal,
      bertoLearning: adapted.adaptation,
      market,
      execution: { simulatedFill: false, status: "SHADOW_PROPOSAL_ONLY" },
      profitability: { calculated: false, reason: "No virtual fill or profitability simulation was performed." },
    },
  };
}

/** A verified-feed proposal is paper-only. Bid/ask are indicative, not a broker fill. */
export function evaluateVerifiedFiveBrainsDemo(snapshot: FeedSnapshot): StrategyDemoEvaluation {
  if (snapshot.evidence.news.newsPolicy === "PAPER_SINGLE_SOURCE" ||
    snapshot.evidence.news.newsPolicy === "PAPER_LATEST_AVAILABLE") {
    return waitForStrategy(DEMO_STRATEGIES.fiveBrains,
      "La politica notizie sperimentale vale solo per il portafoglio PAPER, non per il percorso verificato DEMO.");
  }
  const proposal = evaluateMasterDecision({ ...snapshot.input, feedEvidence: snapshot.evidence });
  const eligible = snapshot.ready && (proposal.decision === "BUY" || proposal.decision === "SELL");
  const indicativeEntry = eligible && snapshot.market
    ? (proposal.decision === "BUY" ? snapshot.market.ask : snapshot.market.bid) : null;
  return {
    strategyId: DEMO_STRATEGIES.fiveBrains, mode: "DEMO", liveEnabled: false,
    state: snapshot.ready ? "EVALUATED" : "WAIT",
    reason: snapshot.ready ? "Verified feeds evaluated; indicative virtual entry only, no broker fill."
      : "One or more required feeds are unavailable, invalid or stale; no virtual entry.",
    result: {
      proposal, market: snapshot.market, evidence: snapshot.evidence,
      execution: { simulatedFill: false, status: "NOT_EXECUTED", virtualEntry: indicativeEntry,
        direction: eligible ? proposal.decision : null, observedAt: eligible ? snapshot.market?.observedAt : null },
      profitability: { calculated: false, reason: "Awaiting a subsequent fresh broker quote; no realized P&L." },
    },
  };
}
function hasCompleteM1Coverage(
  candles: NormalizedM1Candle[],
  to: string,
  sessionDate: string,
): boolean {
  if (!candles.length) return false;
  let previous = Date.parse(candles[0]!.timestamp);
  if (!isNySessionOpen(candles[0]!.timestamp, sessionDate)) return false;
  for (const candle of candles) {
    const time = Date.parse(candle.timestamp);
    if (!Number.isFinite(time) || time % 60_000 !== 0 || time !== previous) return false;
    if (nyDate(candle.timestamp) !== sessionDate) return false;
    if (![candle.open, candle.high, candle.low, candle.close].every(isPositive)) return false;
    previous = time + 60_000;
  }
  const last = Date.parse(candles[candles.length - 1]!.timestamp);
  const requestedEnd = Date.parse(to);
  return requestedEnd >= last && requestedEnd - last < 60_000;
}

function isNySessionOpen(timestamp: string, date: string): boolean {
  if (nyDate(timestamp) !== date) return false;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  return parts.find((part) => part.type === "hour")?.value === "09"
    && parts.find((part) => part.type === "minute")?.value === "30";
}

function nyDate(timestamp: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function readQqq(value: unknown): QqqDailyCandle | undefined {
  if (!isRecord(value)) return undefined;
  const { open, high, low, close } = value;
  if (![open, high, low, close].every(isPositive)
    || (high as number) < Math.max(open as number, close as number)
    || (low as number) > Math.min(open as number, close as number)) return undefined;
  return { open: open as number, high: high as number, low: low as number, close: close as number };
}

function readPreviousSession(value: unknown): PreviousUsSession | undefined {
  if (!isRecord(value)) return undefined;
  const { high, low, close } = value;
  if (![high, low, close].every(isPositive) || (high as number) < (low as number) || value.complete !== true) return undefined;
  return { high: high as number, low: low as number, close: close as number, complete: true };
}

function readSessionKind(value: unknown): Exclude<BertoSessionKind, "CLOSED"> | undefined {
  if (value === undefined || value === "REGULAR") return "REGULAR";
  if (value === "HALF_DAY") return "HALF_DAY";
  return undefined;
}

function readSignal(value: unknown): MasterDecisionInput["technical"] | undefined {
  if (!isRecord(value) || !isScore(value.score)) return undefined;
  if (value.confidence !== undefined && !isScore(value.confidence)) return undefined;
  return {
    score: value.score,
    ...(value.confidence === undefined ? {} : { confidence: value.confidence as number }),
  };
}

function readSafety(value: unknown): SafetyContext | undefined {
  if (!isRecord(value)) return undefined;
  const numericFields = [
    "dailyLossPct", "drawdownPct", "consecutiveLosses", "volatilityShockMultiple",
    "spreadMultiple", "slippageMultiple", "portfolioCorrelation", "minutesToHighImpactEvent", "riskScore",
  ];
  for (const field of numericFields) {
    if (value[field] !== undefined && (typeof value[field] !== "number" || !Number.isFinite(value[field]))) return undefined;
  }
  if (value.dataHealth !== undefined && !["OK", "DEGRADED", "STALE", "INVALID"].includes(String(value.dataHealth))) return undefined;
  if (value.brokerConnected !== undefined && typeof value.brokerConnected !== "boolean") return undefined;
  return value as SafetyContext;
}

function readMarket(value: unknown): { symbol: string; observedAt: string; price: number; provenance: string } | undefined {
  if (!isRecord(value)
    || !nonEmptyString(value.symbol)
    || !isUtcIso(value.observedAt)
    || !isPositive(value.price)) return undefined;
  return {
    symbol: value.symbol,
    observedAt: value.observedAt,
    price: value.price,
    provenance: value.provenance === "VERIFIED_BROKER_QUOTE"
      ? "VERIFIED_BROKER_QUOTE"
      : "USER_SUPPLIED",
  };
}

function isAllowedProvenance(
  value: unknown,
  verifiedSource: string,
  legacySource: string,
  allowVerified: boolean,
): boolean {
  if (value === legacySource) return true;
  if (!allowVerified) return false;
  return isRecord(value) && value.verified === true
    && value.source === verifiedSource
    && nonEmptyString(value.provider)
    && nonEmptyString(value.sourceId)
    && nonEmptyString(value.evidence);
}

function provenanceSource(value: unknown): string {
  if (typeof value === "string") return value;
  return isRecord(value) && typeof value.source === "string" ? value.source : "UNVERIFIED";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
function isScore(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}
function isUtcIso(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
    && !Number.isNaN(Date.parse(value));
}
