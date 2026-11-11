import {
  andrea9StateFeatures, assessAndrea9, type Andrea9PositionForecast, type Bar, type Params, type Position,
} from "./andrea9-engine";

type Scenario = { outcome: "STOP" | "TARGET" | "HORIZON"; netProfit: number; netR: number; weight: number; at: string;
  maxFavorableR: number; maxAdverseR: number; maxGivebackR: number };
type CandidatePath = { index: number; signalAt: string; distance: number; atr: number; bars: Bar[] };
const MIN_ANALOGS = 8;
const MAX_ANALOGS = 30;
const MAX_HORIZON_BARS = 24;
const MAX_HISTORY_BARS = 1000;
const MAX_HISTORY_H4_BARS = 400;

function quantile(values: number[], q: number) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))]!;
}

function emptyForecast(generatedAt: string, horizonBars: number, reason: string, analogCount = 0):
  Andrea9PositionForecast {
  return {
    status: "INSUFFICIENT_HISTORY", method: "HISTORICAL_H1_ANALOGS", generatedAt, horizonBars, analogCount,
    lookbackStart: null, lookbackEnd: null, stopPct: null, targetPct: null, horizonPct: null,
    meanNetProfit: null, medianNetProfit: null, p10NetProfit: null, p90NetProfit: null, meanNetR: null,
    meanMfeR: null, meanMaeR: null, meanGivebackR: null, reason,
  };
}

function swapCost(position: Position, at: string) {
  const elapsedDays = Math.floor(Math.max(0, Date.parse(at) - Date.parse(position.openedAt)) / 86_400_000);
  return elapsedDays * 3 * position.swapPerDay * position.volume;
}

function simulatePath(input: {
  position: Position; candidate: CandidatePath; currentBid: number; spread: number; currentAtr: number;
  pointValue: number; horizonBars: number;
}): Scenario | null {
  const { position, candidate, currentBid, spread, currentAtr, pointValue, horizonBars } = input;
  const direction = position.side === "buy" ? 1 : -1;
  const scale = currentAtr / candidate.atr;
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const origin = candidate.bars[0]!.close;
  let exitPrice: number | null = null;
  let exitAt = "";
  let outcome: Scenario["outcome"] = "HORIZON";
  let lastClose = currentBid;
  const initialR = (position.openPnl ?? 0) / position.riskAmount;
  let maxFavorableR = Math.max(position.movement?.maxFavorableR ?? 0, initialR);
  let maxAdverseR = Math.min(position.movement?.maxAdverseR ?? 0, initialR);
  let peakR = Math.max(position.movement?.peakR ?? 0, initialR);
  let maxGivebackR = position.movement?.maxGivebackR ?? 0;
  const netAt = (price: number, at: string) => {
    const slippedExit = price - direction * position.slippage;
    const costs = position.commission * position.volume * 2 + swapCost(position, at);
    return (slippedExit - position.entry) * direction * position.volume * pointValue - costs;
  };
  const observe = (low: number, high: number, close: number, at: string) => {
    const values = [low, high, close].map(price => netAt(price, at) / position.riskAmount);
    const closeR = values[2]!;
    maxFavorableR = Math.max(maxFavorableR, ...values);
    maxAdverseR = Math.min(maxAdverseR, ...values);
    peakR = Math.max(peakR, ...values);
    maxGivebackR = Math.max(maxGivebackR, peakR - closeR);
  };

  for (const bar of candidate.bars.slice(1, horizonBars + 1)) {
    const open = currentBid + (bar.open - origin) * scale;
    const high = currentBid + (bar.high - origin) * scale;
    const low = currentBid + (bar.low - origin) * scale;
    const close = currentBid + (bar.close - origin) * scale;
    lastClose = close;
    const exitHigh = high + (direction < 0 ? spread : 0);
    const exitLow = low + (direction < 0 ? spread : 0);
    const stopHit = direction > 0 ? exitLow <= position.stop : exitHigh >= position.stop;
    const targetHit = direction > 0 ? exitHigh >= position.takeProfit : exitLow <= position.takeProfit;
    const barEnd = new Date(Date.parse(bar.timestamp) + 3_600_000).toISOString();

    // H1 cannot reveal which barrier was reached first; use the existing conservative stop-first rule.
    if (stopHit) {
      exitPrice = direction > 0 ? Math.min(position.stop, open) : Math.max(position.stop, open + spread);
      exitAt = barEnd; outcome = "STOP"; break;
    }
    if (targetHit) {
      exitPrice = position.takeProfit; exitAt = barEnd; outcome = "TARGET"; break;
    }
    observe(exitLow, exitHigh, close + (direction < 0 ? spread : 0), barEnd);
    exitAt = barEnd;
  }
  if (exitPrice === null) {
    exitPrice = direction > 0 ? lastClose : lastClose + spread;
  }
  const netProfit = netAt(exitPrice, exitAt);
  if (![netProfit, exitPrice, Date.parse(exitAt)].every(Number.isFinite) || position.riskAmount <= 0) return null;
  const netR = netProfit / position.riskAmount;
  maxFavorableR = Math.max(maxFavorableR, netR);
  maxAdverseR = Math.min(maxAdverseR, netR);
  peakR = Math.max(peakR, netR);
  maxGivebackR = Math.max(maxGivebackR, peakR - netR);
  return { outcome, netProfit, netR: netProfit / position.riskAmount,
    weight: 1 / (1 + candidate.distance), at: exitAt, maxFavorableR, maxAdverseR, maxGivebackR };
}

/**
 * Replays independent, similar historical H1 setups from the current liquidation quote.
 * This is a conditional scenario distribution, not a guaranteed forecast or an execution instruction.
 */
export function simulateAndrea9Position(input: {
  position: Position; h1: Bar[]; h4: Bar[]; params: Params; now: string;
  bid: number; ask: number; pointValue: number;
}): Andrea9PositionForecast {
  const { position, h1, h4, params, now, bid, ask, pointValue } = input;
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs) || !Number.isFinite(bid) || !Number.isFinite(ask) || ask < bid ||
    !Number.isFinite(pointValue) || pointValue <= 0) {
    return emptyForecast(now, 0, "Quotazione o valore punto non verificati.");
  }
  const remaining = Math.max(1, params.maxHoldingBars - position.heldBars);
  const horizonBars = Math.min(MAX_HORIZON_BARS, remaining);
  const analysisH1 = h1.slice(-MAX_HISTORY_BARS);
  const analysisH4 = h4.slice(-MAX_HISTORY_H4_BARS);
  let current;
  try {
    current = andrea9StateFeatures(analysisH1, analysisH4, params, nowMs);
  } catch {
    return emptyForecast(now, horizonBars, "Candele H1/H4 native non verificabili.");
  }
  if (!("features" in current)) return emptyForecast(now, horizonBars, current.reason);
  const currentFeatures = current.features;
  const minBars = Math.max(params.zPeriod + 1, params.emaPeriod + 1, params.atrPeriod + 21);
  const spread = Math.max(position.spread, ask - bid);
  const candidates: CandidatePath[] = [];

  for (let index = minBars - 1; index + horizonBars < analysisH1.length; index++) {
    const historical = analysisH1.slice(0, index + 1);
    const signalAtMs = Date.parse(historical.at(-1)!.timestamp) + 3_600_000;
    const historicalH4 = analysisH4.filter(bar => Date.parse(bar.timestamp) + 14_400_000 <= signalAtMs);
    let assessment;
    try { assessment = assessAndrea9(historical, historicalH4, params, signalAtMs); }
    catch { continue; }
    if (assessment.candidate?.side !== position.side || !Number.isFinite(assessment.z) ||
      !Number.isFinite(assessment.slope) || !Number.isFinite(assessment.volatility)) continue;
    const distance = Math.sqrt(
      ((assessment.z! - currentFeatures.z) / 1.5) ** 2 +
      ((assessment.slope! - currentFeatures.slope) / Math.max(0.1, params.maxH4SlopeAtr)) ** 2 +
      ((assessment.volatility! - currentFeatures.volatility) / Math.max(0.25, params.maxVolatilityRatio - 1)) ** 2,
    );
    if (!Number.isFinite(distance) || distance > 4) continue;
    candidates.push({ index, signalAt: assessment.signalAt!, distance,
      atr: assessment.candidate.atr, bars: analysisH1.slice(index, index + horizonBars + 1) });
  }

  candidates.sort((a, b) => a.distance - b.distance);
  const selected: CandidatePath[] = [];
  for (const candidate of candidates) {
    // Avoid counting nearly identical, overlapping future paths as independent observations.
    if (selected.some(item => Math.abs(item.index - candidate.index) <= horizonBars)) continue;
    selected.push(candidate);
    if (selected.length >= MAX_ANALOGS) break;
  }
  const scenarios = selected.map(candidate => simulatePath({
    position, candidate, currentBid: bid, spread, currentAtr: currentFeatures.atr, pointValue, horizonBars,
  })).filter((scenario): scenario is Scenario => scenario !== null);
  const analogCount = scenarios.length;
  if (analogCount < MIN_ANALOGS) {
    return { ...emptyForecast(now, horizonBars,
      `Solo ${analogCount} percorsi storici indipendenti comparabili; ne servono almeno ${MIN_ANALOGS}.`, analogCount),
      lookbackStart: selected.at(-1)?.signalAt ?? null, lookbackEnd: selected[0]?.signalAt ?? null };
  }

  const totalWeight = scenarios.reduce((sum, scenario) => sum + scenario.weight, 0);
  const weightedMean = (pick: (scenario: Scenario) => number) =>
    scenarios.reduce((sum, scenario) => sum + pick(scenario) * scenario.weight, 0) / totalWeight;
  const profits = scenarios.map(scenario => scenario.netProfit);
  const chronological = [...selected].sort((a, b) => a.signalAt.localeCompare(b.signalAt));
  return {
    status: "READY", method: "HISTORICAL_H1_ANALOGS", generatedAt: now, horizonBars, analogCount,
    lookbackStart: chronological[0]?.signalAt ?? null,
    lookbackEnd: chronological.at(-1)?.signalAt ?? null,
    stopPct: weightedMean(scenario => scenario.outcome === "STOP" ? 100 : 0),
    targetPct: weightedMean(scenario => scenario.outcome === "TARGET" ? 100 : 0),
    horizonPct: weightedMean(scenario => scenario.outcome === "HORIZON" ? 100 : 0),
    meanNetProfit: weightedMean(scenario => scenario.netProfit),
    medianNetProfit: quantile(profits, 0.5), p10NetProfit: quantile(profits, 0.1), p90NetProfit: quantile(profits, 0.9),
    meanNetR: weightedMean(scenario => scenario.netR),
    meanMfeR: weightedMean(scenario => scenario.maxFavorableR),
    meanMaeR: weightedMean(scenario => scenario.maxAdverseR),
    meanGivebackR: weightedMean(scenario => scenario.maxGivebackR),
    reason: null,
  };
}
