import type { BertoDemoReview } from "@workspace/api-zod";
import { BERTO_RULES, evaluateFirstTouch, validateBertoSettings, type BertoDailyPlan, type BertoLevelState } from "./bertoGoldenSetup";

/** Expected calendar waits are not failed broker operations. */
export class BertoExpectedWait extends Error {
  constructor(public readonly phase: "WAIT_SESSION" | "WAIT_FIRST_CANDLE", message: string) {
    super(message);
  }
}

export type ReviewCandle = { timestamp: string; open: number; high: number; low: number; close: number };
export type SessionReviewInput = {
  plan: BertoDailyPlan;
  runtimeLevels: BertoLevelState[];
  candles: ReviewCandle[];
  sessionDate: string;
  openAt: string;
  through: string;
  exitAt: string;
  activatedAt: string;
  reviewedAt: string;
  brokerParameterErrors?: string[];
};

/** Re-evaluate actual native candles; never infer a fill or executable historical tick. */
export function buildBertoSessionReview(input: SessionReviewInput): BertoDemoReview {
  const { plan } = input;
  const settings = validateBertoSettings(plan.settings);
  const errors = settings.valid ? [] : [...settings.errors];
  if (!plan.settings) errors.push("Saved parameter evidence is missing.");
  if (plan.sessionKind === "CLOSED") errors.push("The saved plan has no open trading session.");
  if (plan.version !== BERTO_RULES.version) errors.push("Saved plan uses a different rules version.");
  if (plan.strategyId !== BERTO_RULES.id) errors.push("Saved plan belongs to a different strategy.");
  errors.push(...(plan.conformityBlockers ?? []));
  errors.push(...(input.brokerParameterErrors ?? []));
  const start = Date.parse(input.openAt), end = Date.parse(input.through);
  const now = Date.parse(input.reviewedAt), exit = Date.parse(input.exitAt);
  const activated = Date.parse(input.activatedAt);
  if (![start, end, now, exit, activated].every(Number.isFinite)) throw new Error("Invalid native review clocks.");
  const expected = Math.max(0, Math.floor((end - start) / 60_000) + 1);
  const candles = [...input.candles].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const complete = expected > 0 && candles.length === expected && candles.every((bar, index) =>
    Date.parse(bar.timestamp) === start + index * 60_000 && Date.parse(bar.timestamp) + 60_000 <= now &&
    [bar.open, bar.high, bar.low, bar.close].every(v => Number.isFinite(v) && v > 0) &&
    bar.high >= Math.max(bar.open, bar.close) && bar.low <= Math.min(bar.open, bar.close));
  const compatible = errors.length === 0;
  const qualified = complete && compatible;
  const levels = plan.levels.map(level => {
    const runtime = input.runtimeLevels.find(item => item.price === level.price);
    let historical: BertoLevelState = { price: level.price, state: "ARMED" };
    if (qualified && settings.valid && plan.sessionKind !== "CLOSED" && plan.active &&
      (plan.direction === "LONG" || plan.direction === "SHORT")) {
      for (let i = 0; i < candles.length; i++) {
        const bar = candles[i]!;
        // A candle closing at the forced exit cannot authorize a new order.
        if (Date.parse(bar.timestamp) + 60_000 >= exit) break;
        historical = evaluateFirstTouch(historical, {
          low: bar.low, high: bar.high, previousClose: candles[i - 1]?.close ?? bar.open, at: bar.timestamp,
        }, plan.direction, plan.sessionKind, settings.settings);
        if (historical.state === "PENDING_BREAKOUT" && Date.parse(bar.timestamp) < activated) {
          historical = { ...historical, state: "EXPIRED" };
        }
      }
    }
    const signal = qualified ? historical.state === "PENDING_BREAKOUT" : null;
    return {
      price: level.price, runtimeState: runtime?.state ?? "UNKNOWN",
      replayState: qualified ? historical.state : "UNVERIFIED",
      firstTouchAt: historical.firstTouchedAt ?? null, detectedSignal: signal,
      // A mismatch requires investigation, not a fabricated missed fill.
      discrepancy: qualified ? signal === true && runtime?.state === "ARMED" : null,
    };
  });
  return {
    sessionDate: input.sessionDate, reviewedAt: input.reviewedAt, source: "NATIVE_MT5",
    parameterCompatible: compatible, parameterErrors: errors, complete,
    expectedCandles: expected, receivedCandles: candles.length,
    nativeLow: complete ? Math.min(...candles.map(bar => bar.low)) : null,
    nativeHigh: complete ? Math.max(...candles.map(bar => bar.high)) : null,
    lastNativeCandle: candles.at(-1)?.timestamp ?? null, direction: plan.direction, levels,
  };
}

/** The cycle owns its state, but must not overwrite an independently refreshed review. */
export function cycleStatePatch(state: Record<string, unknown>) {
  const { sessionReview: _review, accountCashFlows: _cashFlows, nativePositionMetrics: _metrics,
    nativeReadObservedAt: _nativeRead, ...patch } = state;
  return patch;
}
