import { createHash } from "node:crypto";

/**
 * Causal PAPER-only rule laboratory. No broker/execution dependency.
 * Monetary outcomes are never pooled: comparisons use initial-risk multiples.
 */
export type RuleOutcome = {
  id: string; rule: string; symbol: string; side: "buy" | "sell";
  openedAt: string; closedAt: string; r: number;
  kind: "RECORDED_PAPER" | "RECORDED_DEMO" | "COUNTERFACTUAL";
  movement?: {
    samples: number;
    maxFavorableR: number;
    maxAdverseR: number;
    maxGivebackR: number;
  };
};
export type RuleStats = {
  rule: string; train: number; test: number; meanR: number | null;
  testMeanR: number | null; drawdownR: number | null; lowerBoundR: number | null;
  eligible: boolean;
};
export type LearningState = {
  version: 1; enabled: boolean; activatedAt: string; updatedAt: string | null;
  lastBatchReviewAt: string | null;
  lastBatchReviewEvidenceHash: string | null;
  reviewBatchCount: number;
  phase: "COLLECTING" | "EXPLORING" | "VALIDATED" | "DISABLED";
  profile: "baseline" | "responsive" | "selective" | "strict"; riskMultiplier: number;
  entryBlocked?: boolean;
  exploration?: {
    fingerprint: string; selectedAt: string; visits: Record<string, number>;
    scores: { profile: string; observations: number; meanR: number | null; score: number }[];
    sourceObservations: number; sourceMeanR: number | null;
  };
  outcomes: RuleOutcome[]; shadows: Shadow[]; seen: Record<string, string>;
  report: RuleStats[]; bertoReport: RuleStats[];
  audit: { at: string; from: string; to: string; reason: string }[];
  excluded: number; lastEvaluatedEvidence: string | null;
};
type Shadow = {
  id: string; rule: string; symbol: string; side: "buy" | "sell";
  openedAt: string; lastBar: string; entry: number; stop: number; target: number | null;
  distance: number; cost: number; expiresAt: string;
};
export type ShadowBar = { timestamp: string; open: number; high: number; low: number; close: number };
export const LEARNING_PROFILES = ["baseline", "responsive", "selective", "strict"] as const;
export type RuleEvaluationThreshold = {
  minTrain: number;
  minTest: number;
  minUtcDates: number;
};
/** Andrea9 and Five Brains may adopt a candidate after 15 closed outcomes,
 * split chronologically into 10 training and 5 untouched test outcomes. */
export const PAPER_ADOPTION_THRESHOLD: RuleEvaluationThreshold = {
  minTrain: 10, minTest: 5, minUtcDates: 5,
};
export const PAPER_ADOPTION_BATCH_SIZE = 15;
/** Keep the stricter default for consumers outside the two adaptive PAPER bots. */
const DEFAULT_RULE_EVALUATION_THRESHOLD: RuleEvaluationThreshold = {
  minTrain: 20, minTest: 10, minUtcDates: 5,
};
export const newLearningState = (now: string): LearningState => ({
  version: 1, enabled: true, activatedAt: now, updatedAt: null,
  lastBatchReviewAt: null, lastBatchReviewEvidenceHash: null, reviewBatchCount: 0,
  phase: "COLLECTING",
  profile: "baseline", riskMultiplier: 1, outcomes: [], shadows: [], seen: {},
  report: [], bertoReport: [], audit: [], excluded: 0, lastEvaluatedEvidence: null,
});
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const time = (s: string) => Date.parse(s);
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const rounded = (x: number) => Number(x.toFixed(4));
const evidenceHash = (rows: RuleOutcome[]) => createHash("sha256")
  .update(JSON.stringify(rows.map(o => [o.id, o.rule, o.kind, o.closedAt, o.r])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))))
  .digest("hex");
const valid = (o: RuleOutcome, asOf: number) => finite(o.r) &&
  Number.isFinite(time(o.openedAt)) && time(o.closedAt) > time(o.openedAt) && time(o.closedAt) <= asOf;

/** Purged chronological split: no training position can overlap a test entry.
 * Thresholds are caller-specific; default is 20 training + 10 test observations.
 * Whole-trade outcomes cannot establish the causal effect of an isolated filter.
 */
export function evaluateRules(input: RuleOutcome[], asOf: string,
  threshold: RuleEvaluationThreshold = DEFAULT_RULE_EVALUATION_THRESHOLD): RuleStats[] {
  const rows = [...new Map(input.filter(o => valid(o, time(asOf))).map(o => [o.id, o])).values()];
  const chronological = [...rows].sort((a, b) => time(a.openedAt) - time(b.openedAt));
  const cutoff = chronological[Math.floor(chronological.length * .7)]?.openedAt;
  const boundary = cutoff ? time(cutoff) : Infinity;
  return [...new Set(rows.map(o => o.rule))].sort().map(rule => {
    const all = rows.filter(o => o.rule === rule).sort((a, b) => time(a.openedAt) - time(b.openedAt));
    // One shared boundary for competing rules: one rule's future training must
    // never influence a mixture evaluated on another rule's earlier test.
    const test = all.filter(o => time(o.openedAt) >= boundary);
    const train = all.filter(o => time(o.closedAt) < boundary);
    const values = test.map(o => o.r);
    const avg = values.length ? mean(values) : null;
    const sd = avg !== null && values.length > 1
      ? Math.sqrt(values.reduce((s, r) => s + (r - avg) ** 2, 0) / (values.length - 1)) : Infinity;
    let equity = 0, peak = 0, dd = 0;
    for (const r of values) { equity += r; peak = Math.max(peak, equity); dd = Math.max(dd, peak - equity); }
    const lower = avg !== null && Number.isFinite(sd) ? avg - 2 * sd / Math.sqrt(values.length) : null;
    return {
      rule, train: train.length, test: test.length,
      meanR: train.length ? rounded(mean(train.map(o => o.r))) : null,
      testMeanR: avg === null ? null : rounded(avg), drawdownR: values.length ? rounded(dd) : null,
      lowerBoundR: lower === null ? null : rounded(lower),
      eligible: train.length >= threshold.minTrain && test.length >= threshold.minTest &&
        new Set(all.map(o => o.openedAt.slice(0, 10))).size >= threshold.minUtcDates,
    };
  });
}

/** Profile selection uses training only; the untouched chronological test can
 * approve or reject that one candidate, never choose a different winner. */
export function selectLearning(state: LearningState, berto: RuleOutcome[], now: string,
  threshold: RuleEvaluationThreshold = DEFAULT_RULE_EVALUATION_THRESHOLD): LearningState {
  state.updatedAt = now;
  state.bertoReport = evaluateRules(berto, now, threshold);
  state.report = evaluateRules(state.outcomes, now, threshold);
  if (!state.enabled) { state.phase = "DISABLED"; return state; }
  const signature = [...state.outcomes, ...berto].filter(o => valid(o, time(now)))
    .map(o => `${o.id}:${o.rule}:${o.closedAt}:${o.r}`).sort().join("|");
  if (state.lastEvaluatedEvidence === signature) return state;
  state.lastEvaluatedEvidence = signature;
  const sourceReady = state.bertoReport.some(row => row.eligible);
  const observed = [...new Map([...state.outcomes, ...berto]
    .filter(o => (o.kind === "RECORDED_PAPER" || o.kind === "RECORDED_DEMO") && valid(o, time(now)))
    .map(o => [o.id, o])).values()];
  const reviewedAt = state.lastBatchReviewAt ? time(state.lastBatchReviewAt) : NaN;
  const newClosedOutcomes = Number.isFinite(reviewedAt)
    ? observed.filter(o => time(o.closedAt) > reviewedAt).length
    : 0;
  const reviewedEvidenceHash = Number.isFinite(reviewedAt)
    ? evidenceHash(observed.filter(o => time(o.closedAt) <= reviewedAt)) : null;
  const correctedPriorEvidence = !!state.lastBatchReviewEvidenceHash &&
    reviewedEvidenceHash !== state.lastBatchReviewEvidenceHash;
  state.reviewBatchCount = Number.isFinite(reviewedAt) ? newClosedOutcomes : 0;
  // First adoption waits for a source rule to meet its sample threshold.
  // Later reviews wait for 15 new recorded outcomes across own PAPER and BERTO,
  // while counterfactual paths remain comparisons, never sample-count substitutes.
  const sourceExpired = state.phase === "VALIDATED" && !sourceReady;
  if (Number.isFinite(reviewedAt) && newClosedOutcomes < PAPER_ADOPTION_BATCH_SIZE &&
    !sourceExpired && !correctedPriorEvidence) return state;
  if (!Number.isFinite(reviewedAt) && !sourceReady && state.phase !== "VALIDATED") return state;
  const trainingChoice = state.report.filter(r => r.eligible && r.meanR !== null)
    .sort((a, b) => b.meanR! - a.meanR! || a.rule.localeCompare(b.rule))[0];
  const baseline = state.report.find(r => r.rule === "baseline");
  const confirmed = trainingChoice && trainingChoice.meanR! > 0 &&
    trainingChoice.lowerBoundR !== null && trainingChoice.lowerBoundR > 0 &&
    trainingChoice.testMeanR! > 0 && trainingChoice.drawdownR! <= 4 &&
    (trainingChoice.rule === "baseline" || !!baseline?.eligible &&
      trainingChoice.testMeanR! > baseline.testMeanR! &&
      trainingChoice.drawdownR! <= baseline.drawdownR!);
  // BERTO evidence is a transfer guard, not proof that an Andrea9 rule works.
  const bertoReady = state.bertoReport.filter(r => r.eligible);
  const bertoPositive = bertoReady.some(r => r.meanR! > 0 && r.lowerBoundR! > 0);
  const old = `${state.profile}; risk ×${state.riskMultiplier}`;
  // Losses are actionable evidence, not just missing positive validation.
  // Keep shadow observation running while actual PAPER entries are suspended.
  state.entryBlocked = !!(!confirmed && baseline?.eligible && (baseline.testMeanR! <= 0 || baseline.drawdownR! > 4) ||
    bertoReady.length > 0 && bertoReady.every(r => r.testMeanR! <= 0));
  const validated = !!confirmed && bertoReady.length > 0;
  if (validated && !state.entryBlocked) {
    state.profile = trainingChoice.rule as LearningState["profile"];
    state.riskMultiplier = rounded(Math.max(0.25, Math.min(1,
      trainingChoice.lowerBoundR! / (1 + trainingChoice.drawdownR!))) * (bertoPositive ? 1 : 0.5));
    state.riskMultiplier = Math.max(0.25, state.riskMultiplier);
    state.phase = "VALIDATED";
  } else {
    // A failing or no-longer-verifiable incumbent is revoked, never retained
    // indefinitely. Missing initial evidence does not fabricate an improvement.
    state.profile = "baseline";
    const adverse = baseline?.eligible && (baseline.testMeanR! <= 0 || baseline.drawdownR! > 4) ||
      bertoReady.length > 0 && !bertoPositive;
    state.riskMultiplier = adverse ? 0.25 : 1;
    state.phase = "COLLECTING";
  }
  const next = `${state.profile}; risk ×${state.riskMultiplier}`;
  const latest = observed.reduce((value, outcome) => Math.max(value, time(outcome.closedAt)), -Infinity);
  state.lastBatchReviewAt = Number.isFinite(latest) ? new Date(latest).toISOString() : null;
  state.lastBatchReviewEvidenceHash = evidenceHash(observed);
  state.reviewBatchCount = 0;
  if (old !== next) state.audit.push({ at: now, from: old, to: next,
    reason: validated && !state.entryBlocked ? "Training choice passed purged chronological validation; BERTO risk guard applied."
      : "Insufficient or adverse validation: baseline restored; adverse evidence reduces risk." });
  state.audit = state.audit.slice(-100);
  return state;
}

/** Analytical alternatives only; spread/costs are charged, stop wins an
 * ambiguous OHLC candle, gaps execute at the adverse open. Missing M1 invalidates
 * the observation instead of creating a profitable synthetic path. */
export function advanceShadows(state: LearningState, symbol: string, bars: ShadowBar[],
  quote: { at: string; bid: number; ask: number }, decisions?: Partial<Record<LearningState["profile"], "buy" | "sell" | "wait">>) {
  if (!state.enabled || ![quote.bid, quote.ask].every(finite) || quote.ask < quote.bid) return;
  const now = time(quote.at), spread = quote.ask - quote.bid;
  const closed = bars.filter(b => time(b.timestamp) + 60_000 <= now).sort((a, b) => time(a.timestamp) - time(b.timestamp));
  for (const p of [...state.shadows].filter(p => p.symbol === symbol)) {
    let exit: { price: number; at: string } | undefined;
    let invalid = false;
    for (const b of closed.filter(b => time(b.timestamp) > time(p.lastBar))) {
      if (time(b.timestamp) - time(p.lastBar) !== 60_000 ||
        ![b.open, b.high, b.low, b.close].every(v => finite(v) && v > 0) ||
        b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close)) { invalid = true; break; }
      p.lastBar = b.timestamp;
      // Never use the candle containing the entry quote as full-candle evidence.
      if (time(b.timestamp) <= time(p.openedAt)) continue;
      const stop = p.side === "buy" ? b.low <= p.stop : b.high + spread >= p.stop;
      const target = p.target !== null && (p.side === "buy" ? b.high >= p.target : b.low + spread <= p.target);
      const at = new Date(time(b.timestamp) + 60_000).toISOString();
      if (stop) exit = { at, price: p.side === "buy" ? Math.min(p.stop, b.open) : Math.max(p.stop, b.open + spread) };
    else if (target) exit = { at, price: p.target! };
      else if (time(at) >= time(p.expiresAt)) exit = { at, price: b.close + (p.side === "sell" ? spread : 0) };
      if (exit) break;
    }
    if (!invalid && !exit && decisions?.[p.rule as LearningState["profile"]]) {
      const d = decisions[p.rule as LearningState["profile"]];
      if (d === "wait" || d !== p.side) exit = { at: quote.at, price: p.side === "buy" ? quote.bid : quote.ask };
    }
    if (!invalid && !exit && now >= time(p.expiresAt)) {
      // Without complete closed bars to expiry the result is unknowable.
      invalid = true;
    }
    if (invalid) state.excluded++;
    if (invalid || exit) state.shadows = state.shadows.filter(s => s.id !== p.id);
    if (exit && !invalid && time(exit.at) > time(p.openedAt)) state.outcomes.push({
      id: p.id, rule: p.rule, symbol, side: p.side, openedAt: p.openedAt, closedAt: exit.at,
      r: rounded(((exit.price - p.entry) * (p.side === "buy" ? 1 : -1) - p.cost) / p.distance),
      kind: "COUNTERFACTUAL",
    });
  }
  state.outcomes = state.outcomes.filter(o => now - time(o.closedAt) <= 90 * 86400_000).slice(-3000);
  for (const [key, at] of Object.entries(state.seen)) if (now - time(at) > 7 * 86400_000) delete state.seen[key];
}

export function openShadow(state: LearningState, input: Omit<Shadow, "lastBar">) {
  if (!state.enabled || state.shadows.some(s => s.rule === input.rule && s.symbol === input.symbol) ||
    state.seen[input.id] || time(input.openedAt) < time(state.activatedAt) ||
    ![input.entry, input.stop, input.distance, input.cost].every(finite) ||
    input.distance <= 0 || input.cost < 0 ||
    (input.side === "buy" ? input.stop >= input.entry : input.stop <= input.entry) ||
    input.target !== null && (input.side === "buy" ? input.target <= input.entry : input.target >= input.entry)) return;
  state.seen[input.id] = input.openedAt;
  state.shadows.push({ ...input,
    lastBar: new Date(Math.floor(time(input.openedAt) / 60_000) * 60_000).toISOString() });
}
