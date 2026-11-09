import { LEARNING_PROFILES, type LearningState, type RuleOutcome } from "./adaptive-paper-learning";

const causal = (rows: RuleOutcome[], now: number) => [...new Map(rows.filter(o =>
  Number.isFinite(o.r) && Number.isFinite(Date.parse(o.openedAt)) &&
  Date.parse(o.closedAt) > Date.parse(o.openedAt) && Date.parse(o.closedAt) <= now &&
  Date.parse(o.closedAt) >= now - 90 * 86400000).map(o => [o.id, o])).values()];

/** PAPER experimentation is not certification. A small sample may guide a bounded
 * experiment; it must never be relabeled validated or increase the absolute risk ceiling.
 * Every comparison is causal, and choices are stable between H1 slots/evidence changes.
 */
export function explorePaper(state: LearningState, source: RuleOutcome[], now: string) {
  if (!state.enabled || state.phase === "VALIDATED" || state.entryBlocked) return;
  const timestamp = Date.parse(now);
  const own = causal(state.outcomes, timestamp).filter(o => (LEARNING_PROFILES as readonly string[]).includes(o.rule));
  const rows = causal(source, timestamp);
  const fingerprint = JSON.stringify([Math.floor(timestamp / 3600000),
    own.map(o => [o.id, o.rule, o.r, o.closedAt]).sort(),
    rows.map(o => [o.id, o.rule, o.r, o.closedAt]).sort()]);
  const previous = state.exploration;
  // selectLearning can restore the baseline while assessing certification.
  // Preserve the already selected experiment rather than rotate on every poll.
  if (previous?.fingerprint === fingerprint) {
    const selected = previous.scores.reduce((best, row) => row.score > best.score ? row : best);
    state.profile = selected.profile as LearningState["profile"];
    state.riskMultiplier = experimentalRisk(own.filter(o => o.rule === state.profile), rows);
    state.phase = "EXPLORING";
    return;
  }
  const visits = { ...previous?.visits };
  // Responsive is the first bounded alternative, not a claim that it is already better.
  const order = ["responsive", "baseline", "selective", "strict"] as const;
  const scores = order.map(profile => {
    const outcomes = own.filter(o => o.rule === profile);
    // Bounded utility prevents one extreme outcome from dominating early learning.
    const utility = outcomes.map(o => Math.max(-3, Math.min(3, o.r)));
    const total = utility.reduce((sum, r) => sum + r, 0);
    const downside = utility.reduce((sum, r) => sum + Math.max(0, -r), 0);
    const score = (total - .5 * downside) / (utility.length + 2) +
      Math.sqrt(2 * Math.log(2 + own.length) / (utility.length + 1)) +
      .25 / Math.sqrt(1 + (visits[profile] ?? 0));
    return { profile, observations: outcomes.length,
      meanR: outcomes.length ? outcomes.reduce((sum, o) => sum + o.r, 0) / outcomes.length : null, score };
  });
  const selected = scores.reduce((best, row) => row.score > best.score ? row : best);
  visits[selected.profile] = (visits[selected.profile] ?? 0) + 1;
  state.profile = selected.profile;
  state.riskMultiplier = experimentalRisk(own.filter(o => o.rule === state.profile), rows);
  state.phase = "EXPLORING";
  state.exploration = { fingerprint, selectedAt: now, visits, scores,
    sourceObservations: rows.length,
    sourceMeanR: rows.length ? rows.reduce((sum, o) => sum + o.r, 0) / rows.length : null };
}

function experimentalRisk(own: RuleOutcome[], source: RuleOutcome[]) {
  // Start at half the configured PAPER risk; losses reduce it and positive
  // evidence can restore, but never exceed, the existing configured ceiling.
  const utility = (rows: RuleOutcome[]) => rows.reduce((sum, o) => sum + Math.max(-3, Math.min(3, o.r)), 0) / (rows.length + 4);
  const sourceScore = utility(source), ownScore = utility(own);
  const score = .5 + .25 * sourceScore / (1 + Math.abs(sourceScore)) +
    .25 * ownScore / (1 + Math.abs(ownScore));
  return Math.round(Math.max(.25, Math.min(1, score)) * 10000) / 10000;
}
