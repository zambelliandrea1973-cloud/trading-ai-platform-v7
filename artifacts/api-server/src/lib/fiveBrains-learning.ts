import { LEARNING_PROFILES, newLearningState, selectLearning, PAPER_ADOPTION_BATCH_SIZE, PAPER_ADOPTION_THRESHOLD,
  type LearningState, type RuleOutcome } from "./adaptive-paper-learning";
import { explorePaper } from "./progressive-paper-exploration";
import { fiveBrainsMarket } from "./fiveBrains-markets";
import { evaluateMasterDecision, type MasterDecisionInput, type MasterDecisionResult } from "./masterDecisionEngine";
import { advanceFiveBrainsPaper, initialFiveBrainsPaperBook, type FiveBrainsPaperBook,
  type FiveBrainsPaperMarket, type FiveBrainsPaperSignal } from "./fiveBrains-paper-engine";

export type FiveBrainsLearning = {
  version: 1;
  selection: LearningState;
  trials: Partial<Record<LearningState["profile"], FiveBrainsPaperBook>>;
  source?: RuleOutcome[];
};
export type BrainCandidates = Record<LearningState["profile"], MasterDecisionResult>;
export type FiveBrainsOptionalInputs = {
  allowMissingMacroCalendar?: boolean;
  allowMissingFundamental?: boolean;
};

const clippedR = (r: number) => Math.max(-3, Math.min(3, r));
const sourceBot = (rule: string) => rule.startsWith("BERTO_VARIANT_10:") ? "BERTO_VARIANT_10"
  : rule.startsWith("BERTO_VARIANT_11:") ? "BERTO_VARIANT_11" : rule;

function sourceEdge(rows: RuleOutcome[]) {
  if (!rows.length) return 0;
  const returns = rows.map(row => clippedR(row.r));
  const meanR = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const averageLoss = returns.reduce((sum, r) => sum + Math.max(0, -r), 0) / returns.length;
  return meanR - 0.25 * averageLoss;
}

/** Strategies with stronger, repeated results carry more influence, while each
 * strategy's sub-rules remain independently attributable and losses stay visible. */
function weightedSourceAdjustment(rows: RuleOutcome[]) {
  const byBot = new Map<string, RuleOutcome[]>();
  for (const row of rows) byBot.set(sourceBot(row.rule), [...(byBot.get(sourceBot(row.rule)) ?? []), row]);
  let weighted = 0, totalWeight = 0;
  for (const botRows of byBot.values()) {
    const botEdge = sourceEdge(botRows);
    const botConfidence = botRows.length / (botRows.length + 12);
    const botWeight = botConfidence * (1 + Math.min(1, Math.abs(botEdge)));
    const byRule = new Map<string, RuleOutcome[]>();
    for (const row of botRows) byRule.set(row.rule, [...(byRule.get(row.rule) ?? []), row]);
    let ruleWeighted = 0, ruleWeight = 0;
    for (const ruleRows of byRule.values()) {
      const confidence = ruleRows.length / (ruleRows.length + 4);
      const weight = confidence;
      ruleWeighted += sourceEdge(ruleRows) * weight;
      ruleWeight += weight;
    }
    if (!ruleWeight || !botWeight) continue;
    weighted += botWeight * (ruleWeighted / ruleWeight);
    totalWeight += botWeight;
  }
  const edge = totalWeight ? weighted / totalWeight : 0;
  return 2 * edge / (1 + Math.abs(edge));
}

export function fiveBrainsCandidates(input: MasterDecisionInput, source: RuleOutcome[] = [],
  at = new Date().toISOString(), allowMissingNews = false, symbol = "US500",
  optionalInputs: FiveBrainsOptionalInputs = {}): BrainCandidates {
  const targetSymbol = fiveBrainsMarket(symbol);
  const rows = [...new Map(source.filter(o => (o.symbol === targetSymbol ||
    targetSymbol === "NASDAQ" && ["USTECH", "NAS100"].includes(o.symbol)) &&
    (o.kind === "RECORDED_PAPER" || o.kind === "RECORDED_DEMO") && Number.isFinite(o.r) &&
    Number.isFinite(Date.parse(o.openedAt)) && Date.parse(o.closedAt) > Date.parse(o.openedAt) &&
    Date.parse(o.closedAt) <= Date.parse(at) && Date.parse(o.closedAt) >= Date.parse(at) - 90 * 86400000)
    .map(o => [o.id, o])).values()];
  const adjustment = (side: "buy" | "sell") => {
    // The number and quality of a source bot's results determine its bounded
    // influence; multiple sub-rules from one bot do not count as extra bots.
    return weightedSourceAdjustment(rows.filter(o => o.side === side));
  };
  return Object.fromEntries(LEARNING_PROFILES.map(profile =>
    [profile, evaluateMasterDecision(input, { mode: "PAPER", profile,
      allowMissingNews,
      allowMissingMacroCalendar: optionalInputs.allowMissingMacroCalendar,
      allowMissingFundamental: optionalInputs.allowMissingFundamental,
      buyAdjustment: adjustment("buy"), sellAdjustment: adjustment("sell") })])) as BrainCandidates;
}

export const newFiveBrainsLearning = (at: string): FiveBrainsLearning => ({
  version: 1, selection: newLearningState(at), trials: {},
});

/** Same-symbol and causal source evidence only. Other BERTO contracts cannot
 * certify a Five Brains entry. Counterfactual books never affect real PAPER cash. */
export function advanceFiveBrainsLearning(input: {
  previous?: FiveBrainsLearning; market: FiveBrainsPaperMarket; at: string;
  source?: RuleOutcome[]; candidates?: BrainCandidates; ready: boolean;
  exitSignal?: FiveBrainsPaperSignal;
}): FiveBrainsLearning {
  const learning = structuredClone(input.previous ?? newFiveBrainsLearning(input.at));
  const state = learning.selection;
  const old = `${state.profile}; risk ×${state.riskMultiplier}`;
  const timestamp = Date.parse(input.at);
  const symbol = fiveBrainsMarket(input.market.symbol);
  const source = (input.source ?? learning.source ?? []).filter(o =>
    (o.symbol === symbol || symbol === "NASDAQ" && ["USTECH", "NAS100"].includes(o.symbol)) &&
    Date.parse(o.closedAt) <= timestamp);
  learning.source = source;
  for (const profile of LEARNING_PROFILES) {
    const proposal = input.candidates?.[profile];
    const trial = learning.trials[profile] ?? initialFiveBrainsPaperBook();
    const advanced = advanceFiveBrainsPaper({
      book: trial,
      market: input.market, cycleAt: input.at,
      signal: trial.position && input.exitSignal ? input.exitSignal : {
        ready: input.ready && !!proposal, decision: proposal?.decision,
        hardVeto: proposal?.hardVeto, sizeMultiplier: proposal?.sizeMultiplier ?? 0,
        newsPolicy: input.exitSignal?.newsPolicy ?? "PAPER_SINGLE_SOURCE",
        newsPending: input.exitSignal?.newsPending,
        newsPublishedAt: input.exitSignal?.newsPublishedAt },
    });
    learning.trials[profile] = advanced.book;
    for (const trade of advanced.trades) {
      if (!trade.riskAmount || trade.riskAmount <= 0) continue;
      const id = trialId(profile, trade.openedAt);
      if (state.outcomes.some(o => o.id === id && o.kind === "RECORDED_PAPER")) continue;
      state.outcomes = state.outcomes.filter(o => o.id !== id);
      state.outcomes.push({ id, rule: profile, symbol, side: trade.side,
        openedAt: trade.openedAt, closedAt: trade.closedAt, r: trade.netProfit / trade.riskAmount,
        kind: "COUNTERFACTUAL" });
    }
  }
  state.outcomes = state.outcomes.filter(o => Date.parse(o.closedAt) >= timestamp - 90 * 86400000).slice(-2000);
  selectLearning(state, source, input.at, PAPER_ADOPTION_THRESHOLD);
  explorePaper(state, source, input.at);
  const next = `${state.profile}; risk ×${state.riskMultiplier}`;
  if (old !== next) state.audit.push({ at: input.at, from: old, to: next,
    reason: state.phase === "EXPLORING" ? "EXPLORATORY_PAPER_UPDATE" : "EVIDENCE_REASSESSMENT" });
  state.audit = state.audit.slice(-100);
  return learning;
}

const trialId = (profile: string, openedAt: string) => `five:${profile}:${openedAt}`;

export function recordFiveBrainsOutcome(learning: FiveBrainsLearning, trade: {
  openedAt: string; closedAt: string; side: "buy" | "sell"; netProfit: number; riskAmount?: number | null; symbol?: string;
}, profile: LearningState["profile"]) {
  if (!trade.riskAmount || trade.riskAmount <= 0 || !Number.isFinite(trade.netProfit)) return;
  const id = trialId(profile, trade.openedAt);
  learning.selection.outcomes = learning.selection.outcomes.filter(o => o.id !== id);
  learning.selection.outcomes.push({ id, rule: profile, symbol: fiveBrainsMarket(trade.symbol), side: trade.side,
    openedAt: trade.openedAt, closedAt: trade.closedAt, r: trade.netProfit / trade.riskAmount,
    kind: "RECORDED_PAPER" });
}

/** Learning changes entries only: existing positions retain their signal exit
 * rules and stop. A stale proposal is never made ready by exploration. */
export function learnedFiveBrainsSignal(base: FiveBrainsPaperSignal, learning: FiveBrainsLearning,
  candidates?: BrainCandidates): FiveBrainsPaperSignal {
  const state = learning.selection, proposal = candidates?.[state.profile];
  if (!base.ready || !proposal) return { ...base, ready: false };
  return { ...base, decision: proposal.decision, hardVeto: proposal.hardVeto || state.entryBlocked,
    sizeMultiplier: Math.max(0, Math.min(1, proposal.sizeMultiplier)) * state.riskMultiplier,
    learningProfile: state.profile };
}

export function fiveBrainsLearningSummary(learning?: FiveBrainsLearning) {
  if (!learning) return null;
  const s = learning.selection;
  const movement = (learning.source ?? []).flatMap(outcome => outcome.movement ? [outcome.movement] : []);
  const meanMovement = (key: "maxFavorableR" | "maxAdverseR" | "maxGivebackR") =>
    movement.length ? Number((movement.reduce((sum, item) => sum + item[key], 0) / movement.length).toFixed(4)) : null;
  return { phase: s.phase, profile: s.profile, riskMultiplier: s.riskMultiplier,
    minimumSample: PAPER_ADOPTION_THRESHOLD.minTrain + PAPER_ADOPTION_THRESHOLD.minTest,
    minimumTraining: PAPER_ADOPTION_THRESHOLD.minTrain,
    minimumTest: PAPER_ADOPTION_THRESHOLD.minTest,
    minimumDays: PAPER_ADOPTION_THRESHOLD.minUtcDates,
    reviewBatchSize: PAPER_ADOPTION_BATCH_SIZE,
    lastBatchReviewAt: s.lastBatchReviewAt,
    reviewBatchCount: s.reviewBatchCount ?? 0,
    entryBlocked: s.entryBlocked === true, updatedAt: s.updatedAt,
    sourceObservations: learning.source?.length ?? 0,
    sourceDemo: learning.source?.filter(o => o.kind === "RECORDED_DEMO").length ?? 0,
    sourcePaper: learning.source?.filter(o => o.kind === "RECORDED_PAPER").length ?? 0,
    sourceMovementObservations: movement.length,
    sourceMeanMfeR: meanMovement("maxFavorableR"),
    sourceMeanMaeR: meanMovement("maxAdverseR"),
    sourceMeanGivebackR: meanMovement("maxGivebackR"),
    sourceWinRatePct: learning.source?.length ? learning.source.filter(o => o.r > 0).length / learning.source.length * 100 : null,
    sourceMeanR: s.exploration?.sourceMeanR ?? null,
    recorded: s.outcomes.filter(o => o.kind === "RECORDED_PAPER").length,
    counterfactual: s.outcomes.filter(o => o.kind === "COUNTERFACTUAL").length,
    scores: s.exploration?.scores ?? [], report: s.report, bertoReport: s.bertoReport,
    audit: s.audit.slice(-10) };
}
