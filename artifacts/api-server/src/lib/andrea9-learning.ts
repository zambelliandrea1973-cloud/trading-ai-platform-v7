import { assessAndrea9, Andrea9Parameters, digest, type Params, type Bar, type Assessment } from "./andrea9-engine";
import { advanceShadows, evaluateRules, LEARNING_PROFILES, newLearningState, openShadow, selectLearning,
  PAPER_ADOPTION_THRESHOLD,
  type LearningState, type RuleOutcome } from "./adaptive-paper-learning";
import { explorePaper } from "./progressive-paper-exploration";

export type SourceCombination = { rule: string; weight: number; testMeanR: number; drawdownR: number; lowerBoundR: number };
export type Andrea9Learning = {
  version: 1;
  symbols: Record<string, LearningState>;
  combinations: Record<string, SourceCombination[]>;
  lastCheckedAt: string | null;
  excluded: number;
  truncated: boolean;
  sources: { strategyId: string; symbol: string; observations: number }[];
  changes: { at: string; symbol: string; from: string; to: string; reason: string }[];
};
export const initialLearning = (): Andrea9Learning => ({
  version: 1, symbols: {}, combinations: {}, lastCheckedAt: null, excluded: 0,
  truncated: false, sources: [], changes: [],
});

/** Entry hypotheses only. Contract, stop, costs and absolute risk ceilings are never optimized away. */
export function profileParams(base: Params, profile: LearningState["profile"], riskMultiplier = 1): Params {
  return Andrea9Parameters.parse({
    ...base,
    zThreshold: profile === "responsive" ? Math.max(1.5, base.zThreshold * .8)
      : profile === "strict" ? Math.min(4, base.zThreshold * 1.25) : base.zThreshold,
    maxH4SlopeAtr: profile === "selective" || profile === "strict" ? base.maxH4SlopeAtr * .75 : base.maxH4SlopeAtr,
    maxVolatilityRatio: profile === "strict" ? Math.max(1, base.maxVolatilityRatio * .8) : base.maxVolatilityRatio,
    riskPercent: base.riskPercent * Math.max(.25, Math.min(1, riskMultiplier)),
  });
}

/** Training chooses source weights. Holdout performance may reject, but never tune those weights.
 * Strategies on unrelated contracts remain visible as sources, never as transferable evidence.
 * These are combinations of whole strategy/submethod outcomes, not causal claims about isolated filters.
 */
export function sourceCombination(outcomes: RuleOutcome[], now: string): SourceCombination[] {
  const stats = evaluateRules(outcomes, now, PAPER_ADOPTION_THRESHOLD);
  const candidates = stats.filter(s => s.eligible && s.meanR! > 0);
  const total = candidates.reduce((sum, s) => sum + s.meanR!, 0);
  if (!total || candidates.some(s => s.lowerBoundR === null || s.lowerBoundR <= 0 || s.drawdownR! > 4)) return [];
  return candidates.map(s => ({
    rule: s.rule, weight: s.meanR! / total, testMeanR: s.testMeanR!, drawdownR: s.drawdownR!, lowerBoundR: s.lowerBoundR!,
  }));
}

export function updateSourceLearning(learning: Andrea9Learning, evidence: {
  outcomes: RuleOutcome[]; excluded: number; truncated: boolean;
  sources: Andrea9Learning["sources"];
}, now: string, activeFrom: string) {
  learning.lastCheckedAt = now;
  learning.excluded = evidence.excluded;
  learning.truncated = evidence.truncated;
  learning.sources = evidence.sources;
  for (const symbol of ["US500", "NASDAQ"]) {
    const state = learning.symbols[symbol] ??= newLearningState(activeFrom);
    // A source can contribute only after its actual closure. An incomplete query cannot validate a winner.
    const rows = evidence.truncated ? [] : evidence.outcomes.filter(o => o.symbol === symbol && o.closedAt <= now);
    const before = `${state.profile}; risk ×${state.riskMultiplier}; entries ${!state.entryBlocked}`;
    const combination = sourceCombination(rows, now);
    learning.combinations[symbol] = combination;
    // The laboratory must demonstrate the benefit on Andrea9's own alternative entries as well.
    selectLearning(state, rows, now, PAPER_ADOPTION_THRESHOLD);
    if (!combination.length && state.phase === "VALIDATED") {
      state.profile = "baseline"; state.phase = "COLLECTING";
      state.riskMultiplier = .25;
    }
    // BERTO rule mixtures directly size the following PAPER entries, not merely a displayed ranking.
    // A positive but fragile source mixture grants less of Andrea9's existing risk budget.
    if (state.phase === "VALIDATED" && combination.length) {
      const sourceRisk = combination.reduce((sum, s) =>
        sum + s.weight * Math.max(.25, Math.min(1, s.lowerBoundR / (1 + s.drawdownR))), 0);
      state.riskMultiplier = Math.max(.25, Math.min(state.riskMultiplier, sourceRisk));
    }
    // Certification thresholds do not prevent learning from starting.
    if (!evidence.truncated) explorePaper(state, rows, now);
    const after = `${state.profile}; risk ×${state.riskMultiplier}; entries ${!state.entryBlocked}`;
    if (before !== after) learning.changes.push({ at: now, symbol, from: before, to: after,
      reason: state.phase === "VALIDATED" ? "VALIDATED_PROFILE_AND_SOURCE_MIXTURE"
        : state.phase === "EXPLORING" ? "EXPLORATORY_PAPER_UPDATE" : "INSUFFICIENT_OR_ADVERSE_EVIDENCE" });
  }
  learning.changes = learning.changes.slice(-100);
}

export function observeAlternatives(learning: Andrea9Learning, symbol: string, base: Params,
  market: { h1: Bar[]; h4: Bar[]; m1: Bar[]; bid: number; ask: number; quoteAt: string; pointValue: number;
    riskChecks: { buy: { volume?: number; swapPerLotPerDay?: number }; sell: { volume?: number; swapPerLotPerDay?: number } } },
  now: string) {
  const state = learning.symbols[symbol];
  if (!state) return;
  advanceShadows(state, symbol, market.m1, { at: market.quoteAt, bid: market.bid, ask: market.ask });
  const age = Date.parse(now) - Date.parse(market.quoteAt);
  if (!Number.isFinite(age) || age < -1000 || age > 10000) return;
  for (const profile of LEARNING_PROFILES) {
    const params = profileParams(base, profile);
    const a = assessAndrea9(market.h1, market.h4, params, Date.parse(now));
    const c = a.candidate;
    if (!c || Date.parse(market.quoteAt) < Date.parse(c.signalAt)) continue;
    const direction = c.side === "buy" ? 1 : -1;
    const slip = params.slippageAtr * c.atr;
    const entry = (c.side === "buy" ? market.ask : market.bid) + direction * slip;
    const distance = params.stopAtr * c.atr;
    const risk = market.riskChecks[c.side];
    // Never call absent swap data zero, even in a counterfactual.
    if (risk.swapPerLotPerDay == null || !Number.isFinite(risk.swapPerLotPerDay) ||
      market.ask - market.bid > params.maxSpreadAtr * c.atr) continue;
    const cost = slip + 2 * params.commissionPerLot / market.pointValue +
      30 * risk.swapPerLotPerDay / market.pointValue;
    if (((c.ema - entry) * direction - cost) / distance < params.minRewardRisk) continue;
    openShadow(state, {
      id: digest([profile, symbol, c.signalAt]), rule: profile, symbol, side: c.side,
      openedAt: market.quoteAt, entry, stop: entry - direction * distance, target: c.ema,
      distance, cost, expiresAt: new Date(Date.parse(market.quoteAt) + params.maxHoldingBars * 3600000).toISOString(),
    });
  }
}

export function learnedAssessment(learning: Andrea9Learning, symbol: string, base: Params,
  h1: Bar[], h4: Bar[], now: number): { assessment: Assessment; params: Params } {
  const state = learning.symbols[symbol];
  const params = profileParams(base, state?.profile ?? "baseline", state?.riskMultiplier ?? 1);
  const assessment = assessAndrea9(h1, h4, params, now);
  return { params, assessment: state?.entryBlocked ? {
    ...assessment, candidate: undefined,
    reason: "WAIT_LEARNING_LOSSES: nuovi ingressi sospesi per risultati negativi verificati; confronto alternative ancora attivo.",
  } : assessment };
}
