import { LEARNING_PROFILES, newLearningState, selectLearning, type LearningState, type RuleOutcome } from "./adaptive-paper-learning";
import { explorePaper } from "./progressive-paper-exploration";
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

export function fiveBrainsCandidates(input: MasterDecisionInput, source: RuleOutcome[] = [],
  at = new Date().toISOString(), allowMissingNews = false): BrainCandidates {
  const rows = [...new Map(source.filter(o => o.symbol === "US500" && Number.isFinite(o.r) &&
    Number.isFinite(Date.parse(o.openedAt)) && Date.parse(o.closedAt) > Date.parse(o.openedAt) &&
    Date.parse(o.closedAt) <= Date.parse(at) && Date.parse(o.closedAt) >= Date.parse(at) - 90 * 86400000)
    .map(o => [o.id, o])).values()];
  // Each rule gets its own shrinkage estimate; high-frequency strategies cannot
  // dominate just by producing more trades. Influence is bounded to two score points.
  const adjustment = (side: "buy" | "sell") => {
    const rules = [...new Set(rows.filter(o => o.side === side).map(o => o.rule))];
    const utilities = rules.map(rule => {
      const samples = rows.filter(o => o.side === side && o.rule === rule);
      return samples.reduce((sum, o) => sum + Math.max(-3, Math.min(3, o.r)) -
        .5 * Math.max(0, -o.r), 0) / (samples.length + 4);
    });
    const score = utilities.reduce((sum, n) => sum + n, 0) / Math.max(1, utilities.length);
    return 2 * score / (1 + Math.abs(score));
  };
  return Object.fromEntries(LEARNING_PROFILES.map(profile =>
    [profile, evaluateMasterDecision(input, { mode: "PAPER", profile,
      allowMissingNews,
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
  const source = (input.source ?? learning.source ?? []).filter(o => o.symbol === "US500" && Date.parse(o.closedAt) <= timestamp);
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
      state.outcomes.push({ id, rule: profile, symbol: "US500", side: trade.side,
        openedAt: trade.openedAt, closedAt: trade.closedAt, r: trade.netProfit / trade.riskAmount,
        kind: "COUNTERFACTUAL" });
    }
  }
  state.outcomes = state.outcomes.filter(o => Date.parse(o.closedAt) >= timestamp - 90 * 86400000).slice(-2000);
  selectLearning(state, source, input.at);
  explorePaper(state, source, input.at);
  const next = `${state.profile}; risk ×${state.riskMultiplier}`;
  if (old !== next) state.audit.push({ at: input.at, from: old, to: next,
    reason: state.phase === "EXPLORING" ? "EXPLORATORY_PAPER_UPDATE" : "EVIDENCE_REASSESSMENT" });
  state.audit = state.audit.slice(-100);
  return learning;
}

const trialId = (profile: string, openedAt: string) => `five:${profile}:${openedAt}`;

export function recordFiveBrainsOutcome(learning: FiveBrainsLearning, trade: {
  openedAt: string; closedAt: string; side: "buy" | "sell"; netProfit: number; riskAmount?: number | null;
}, profile: LearningState["profile"]) {
  if (!trade.riskAmount || trade.riskAmount <= 0 || !Number.isFinite(trade.netProfit)) return;
  const id = trialId(profile, trade.openedAt);
  learning.selection.outcomes = learning.selection.outcomes.filter(o => o.id !== id);
  learning.selection.outcomes.push({ id, rule: profile, symbol: "US500", side: trade.side,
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
  return { phase: s.phase, profile: s.profile, riskMultiplier: s.riskMultiplier,
    entryBlocked: s.entryBlocked === true, updatedAt: s.updatedAt,
    sourceObservations: learning.source?.length ?? 0,
    sourceDemo: learning.source?.filter(o => o.kind === "RECORDED_DEMO").length ?? 0,
    sourcePaper: learning.source?.filter(o => o.kind === "RECORDED_PAPER").length ?? 0,
    sourceWinRatePct: learning.source?.length ? learning.source.filter(o => o.r > 0).length / learning.source.length * 100 : null,
    sourceMeanR: s.exploration?.sourceMeanR ?? null,
    recorded: s.outcomes.filter(o => o.kind === "RECORDED_PAPER").length,
    counterfactual: s.outcomes.filter(o => o.kind === "COUNTERFACTUAL").length,
    scores: s.exploration?.scores ?? [], report: s.report, bertoReport: s.bertoReport,
    audit: s.audit.slice(-10) };
}
