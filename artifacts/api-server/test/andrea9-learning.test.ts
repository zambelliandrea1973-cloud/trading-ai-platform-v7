import assert from "node:assert/strict";
import test from "node:test";
import { newLearningState, selectLearning, evaluateRules, PAPER_ADOPTION_THRESHOLD, type RuleOutcome } from "../src/lib/adaptive-paper-learning";
import { initialLearning, profileParams, updateSourceLearning, observeAlternatives, learnedAssessment,
  sourceCombination } from "../src/lib/andrea9-learning";
import { paperEvidence } from "../src/lib/andrea9-learning-evidence";
import { DEFAULT_ANDREA9 } from "../src/lib/andrea9-engine";
import { at, reentry, bars } from "./andrea9-fixtures";

const now = "2026-10-30T13:00:01.000Z";
function outcomes(rule: string, r: number, count = 40, symbol = "US500"): RuleOutcome[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${rule}:${i}`, rule, symbol, side: "buy", kind: "RECORDED_PAPER",
    openedAt: new Date(Date.parse("2026-09-01T08:00:00Z") + i * 86400000).toISOString(),
    closedAt: new Date(Date.parse("2026-09-01T09:00:00Z") + i * 86400000).toISOString(), r,
  }));
}
const evidence = (rows: RuleOutcome[]) => ({ outcomes: rows, sources: [], excluded: 0, truncated: false });
const profitableLab = () => {
  const state = initialLearning();
  state.symbols.US500 = newLearningState("2026-09-01T00:00:00Z");
  state.symbols.US500.outcomes = [...outcomes("baseline", .2), ...outcomes("responsive", 1)];
  return state;
};

test("exploration starts without fabricated validation, and unrelated contracts are not transferred", () => {
  const state = initialLearning();
  updateSourceLearning(state, evidence(outcomes("BERTO_GBPUSD_ASIA", 2, 40, "GBPUSD")), now, now);
  assert.equal(state.symbols.US500.phase, "EXPLORING");
  assert.equal(state.symbols.US500.profile, "responsive");
  assert.equal(state.combinations.US500.length, 0);
  assert.equal(state.symbols.NASDAQ.riskMultiplier, .5);
  updateSourceLearning(state, evidence(outcomes("BERTO_VARIANT_10:RESPINTA", 2)), now, now);
  assert.equal(state.combinations.US500.length, 1);
  assert.equal(state.symbols.US500.phase, "EXPLORING", "Profitable BERTO is not proof about Andrea9's variant");
});

test("a validated alternative and BERTO mixture change actual entry settings and risk within ceilings", () => {
  const learning = profitableLab();
  const rows = [...outcomes("BERTO_VARIANT_2", .8), ...outcomes("BERTO_VARIANT_10:RESPINTA", .4)];
  updateSourceLearning(learning, evidence(rows), now, now);
  const state = learning.symbols.US500;
  assert.equal(state.phase, "VALIDATED");
  assert.equal(state.profile, "responsive");
  assert.ok(state.riskMultiplier < 1 && state.riskMultiplier >= .25);
  assert.equal(learning.combinations.US500.length, 2);
  assert.ok(Math.abs(learning.combinations.US500.reduce((s, v) => s + v.weight, 0) - 1) < 1e-10);
  const { h1, h4 } = reentry();
  const effective = learnedAssessment(learning, "US500", DEFAULT_ANDREA9, h1, h4, at);
  assert.equal(effective.params.zThreshold, 1.6);
  assert.ok(effective.params.riskPercent < DEFAULT_ANDREA9.riskPercent);
  assert.equal(effective.params.stopAtr, DEFAULT_ANDREA9.stopAtr);
  assert.equal(effective.params.maxAggregateRiskPercent, DEFAULT_ANDREA9.maxAggregateRiskPercent);
  assert.equal(effective.assessment.candidate?.side, "buy");
  assert.equal(learning.changes.filter(c => c.symbol === "US500").length, 1);
  const snapshot = JSON.stringify(learning);
  updateSourceLearning(learning, evidence(rows), now, now);
  assert.equal(JSON.stringify(learning), snapshot, "Repeated polling must not continually cut risk or duplicate changes");
});

test("verified negative outcomes suspend entries but leave observation and automatic recovery running", () => {
  const learning = profitableLab();
  updateSourceLearning(learning, evidence(outcomes("BERTO_VARIANT_2", -1)), now, now);
  assert.equal(learning.symbols.US500.entryBlocked, true);
  assert.equal(learning.symbols.US500.riskMultiplier, .25);
  const { h1, h4 } = reentry();
  const answer = learnedAssessment(learning, "US500", DEFAULT_ANDREA9, h1, h4, at);
  assert.equal(answer.assessment.candidate, undefined);
  assert.match(answer.assessment.reason, /WAIT_LEARNING_LOSSES/);
  observeAlternatives(learning, "US500", { ...DEFAULT_ANDREA9, commissionPerLot: 0 }, {
    h1, h4, m1: bars(20, 60000), bid: 98, ask: 98.02, pointValue: 1, quoteAt: now,
    riskChecks: { buy: { swapPerLotPerDay: 0 }, sell: { swapPerLotPerDay: 0 } },
  }, now);
  assert.ok(learning.symbols.US500.shadows.length > 0, "Even an untradeable lot can be examined per unit with verified costs");
  updateSourceLearning(learning, evidence(outcomes("BERTO_VARIANT_2", 1)), now, now);
  assert.equal(learning.symbols.US500.entryBlocked, false);
  assert.equal(learning.symbols.US500.phase, "VALIDATED");
});

test("a failing baseline is replaced by a validated better variant rather than permanently blocking it", () => {
  const learning = profitableLab();
  learning.symbols.US500.outcomes = [...outcomes("baseline", -.2), ...outcomes("selective", 1)];
  updateSourceLearning(learning, evidence(outcomes("BERTO_VARIANT_2", .8)), now, now);
  assert.equal(learning.symbols.US500.entryBlocked, false);
  assert.equal(learning.symbols.US500.profile, "selective");
});

test("later losses or an incomplete source snapshot revoke the previous winner", () => {
  const learning = profitableLab();
  const source = outcomes("BERTO_VARIANT_2", 1);
  updateSourceLearning(learning, evidence(source), now, now);
  const state = learning.symbols.US500;
  state.outcomes = state.outcomes.map(o => o.rule === "responsive" ? { ...o, r: -1 } : o);
  updateSourceLearning(learning, evidence(source), now, now);
  assert.notEqual(state.profile, "responsive", "Corrected losses invalidate the previous winner and guide a different experiment");
  state.outcomes = [...outcomes("baseline", .2), ...outcomes("responsive", 1)];
  updateSourceLearning(learning, { ...evidence(source), truncated: true }, now, now);
  assert.notEqual(state.phase, "VALIDATED");
  assert.equal(state.profile, "baseline");
});

test("holdout losses cannot be hidden by selecting another profitable-looking source after validation", () => {
  const profitable = outcomes("BERTO_VARIANT_2", 1);
  const failed = outcomes("BERTO_VARIANT_10", 1).map((o, i) => ({ ...o, r: i < 28 ? 2 : -1 }));
  assert.equal(sourceCombination([...profitable, ...failed], now).length, 0);
  const solo = sourceCombination(profitable, now);
  assert.equal(solo.length, 1);
  const future = outcomes("FUTURE_WINNER", 100).map(o => ({
    ...o, openedAt: "2026-11-01T08:00:00Z", closedAt: "2026-11-02T09:00:00Z",
  }));
  assert.deepEqual(evaluateRules([...profitable, ...future], now), evaluateRules(profitable, now));
  assert.deepEqual(evaluateRules([...profitable, ...profitable], now), evaluateRules(profitable, now));
});

test("Andrea9 adopts source rules at 15 outcomes while the shared default remains 30", () => {
  const enough = outcomes("BERTO_VARIANT_2", 1, 15);
  const below = outcomes("BERTO_VARIANT_2", 1, 14);
  assert.equal(evaluateRules(enough, now, PAPER_ADOPTION_THRESHOLD)[0]?.eligible, true);
  assert.equal(evaluateRules(below, now, PAPER_ADOPTION_THRESHOLD)[0]?.eligible, false);
  assert.equal(evaluateRules(enough, now)[0]?.eligible, false,
    "Consumers outside Andrea9 and Five Brains keep the existing 30-outcome threshold");
  assert.equal(sourceCombination(enough, now).length, 1);
  assert.equal(sourceCombination(below, now).length, 0);

  const learning = profitableLab();
  updateSourceLearning(learning, evidence(enough), now, now);
  assert.equal(learning.symbols.US500?.phase, "VALIDATED");
});

test("adoption reviews wait for 15 new recorded outcomes, including own PAPER trades", () => {
  const learning = profitableLab();
  const state = learning.symbols.US500!;
  const firstSourceBatch = outcomes("BERTO_VARIANT_2", .8, 15);
  selectLearning(state, firstSourceBatch, now, PAPER_ADOPTION_THRESHOLD);
  assert.equal(state.phase, "VALIDATED");
  const firstReviewAt = state.lastBatchReviewAt;
  assert.ok(firstReviewAt);

  const nextSourceOutcomes = Array.from({ length: 14 }, (_, i) => {
    const opened = Date.parse(`2026-10-${String(i + 11).padStart(2, "0")}T08:00:00.000Z`);
    return { id: `next-source-${i}`, rule: "BERTO_VARIANT_2", symbol: "US500",
      side: "buy" as const, openedAt: new Date(opened).toISOString(),
      closedAt: new Date(opened + 60 * 60_000).toISOString(), r: -1, kind: "RECORDED_PAPER" as const };
  });
  state.outcomes.push({ id: "counterfactual-only", rule: "strict", symbol: "US500", side: "buy",
    openedAt: "2026-10-25T08:00:00.000Z", closedAt: "2026-10-25T09:00:00.000Z",
    r: 5, kind: "COUNTERFACTUAL" });
  selectLearning(state, [...firstSourceBatch, ...nextSourceOutcomes], now, PAPER_ADOPTION_THRESHOLD);
  assert.equal(state.lastBatchReviewAt, firstReviewAt,
    "Counterfactuals do not count toward the next 15 observed outcomes");
  assert.equal(state.phase, "VALIDATED", "The adopted rule stays in place while its next batch fills");

  state.outcomes.push({ id: "own-paper-15", rule: "responsive", symbol: "US500", side: "buy",
    openedAt: "2026-10-25T10:00:00.000Z", closedAt: "2026-10-25T11:00:00.000Z",
    r: -.5, kind: "RECORDED_PAPER" });
  selectLearning(state, [...firstSourceBatch, ...nextSourceOutcomes], now, PAPER_ADOPTION_THRESHOLD);
  assert.equal(state.lastBatchReviewAt, "2026-10-25T11:00:00.000Z",
    "The bot's own PAPER close completes the mixed 15-outcome batch");
});

test("loss-only own trials stop entries; insufficient samples and a profitable headline do not invent validation", () => {
  const state = newLearningState(now);
  state.outcomes = outcomes("baseline", -1);
  selectLearning(state, outcomes("BERTO_VARIANT_2", 1), now);
  assert.equal(state.entryBlocked, true);
  assert.equal(state.phase, "COLLECTING");
  const small = newLearningState(now);
  small.outcomes = outcomes("responsive", 50, 3);
  selectLearning(small, outcomes("BERTO_VARIANT_2", 100, 3), now);
  assert.equal(small.profile, "baseline");
});

test("entry alternative changes only bounded filters; quotes and unverified costs cannot invent a trial", () => {
  for (const profile of ["baseline", "responsive", "selective", "strict"] as const) {
    const p = profileParams(DEFAULT_ANDREA9, profile, 100);
    assert.ok(p.riskPercent <= .5);
    assert.equal(p.stopAtr, 1.5);
    assert.equal(p.commissionPerLot, DEFAULT_ANDREA9.commissionPerLot);
  }
  const learning = initialLearning();
  updateSourceLearning(learning, evidence([]), now, now);
  const { h1, h4 } = reentry();
  const market = { h1, h4, m1: bars(20, 60000), bid: 98, ask: 98.02, pointValue: 1,
    quoteAt: now, riskChecks: { buy: {}, sell: {} } };
  observeAlternatives(learning, "US500", DEFAULT_ANDREA9, market, now);
  assert.equal(learning.symbols.US500.shadows.length, 0);
  observeAlternatives(learning, "US500", DEFAULT_ANDREA9, {
    ...market, riskChecks: { buy: { swapPerLotPerDay: 0 }, sell: { swapPerLotPerDay: 0 } },
    quoteAt: new Date(at - 11000).toISOString(),
  }, now);
  assert.equal(learning.symbols.US500.shadows.length, 0);
});

test("closed group attribution includes winners and losers, separates B10 methods, and excludes open groups and missing risk", () => {
  const active = [{ strategyId: "BERTO_VARIANT_10", brokerSymbol: "US500",
    state: { positions: [{ group: "B10:RS:open" }] } }];
  const row = (id: string, group: string, netProfit: number, riskAmount = 10,
    pnlHistory?: { at: string; netProfit: number }[]) => ({
    id, strategyId: "BERTO_VARIANT_10", evidence: { group, netProfit, riskAmount, side: "buy",
      openedAt: "2026-10-01T08:00:00Z", closedAt: "2026-10-01T09:00:00Z",
      ...(pnlHistory ? { pnlHistory } : {}) },
  });
  const result = paperEvidence({ active, rows: [
    row("a", "B10:RS:one", 20, 10, [
      { at: "2026-10-01T08:00:00Z", netProfit: 0 },
      { at: "2026-10-01T08:30:00Z", netProfit: 30 },
      { at: "2026-10-01T09:00:00Z", netProfit: 20 },
    ]),
    row("b", "B10:RS:one", -5, 10, [
      { at: "2026-10-01T08:00:00Z", netProfit: 0 },
      { at: "2026-10-01T08:30:00Z", netProfit: -10 },
      { at: "2026-10-01T09:00:00Z", netProfit: -5 },
    ]),
    row("c", "B10:RS:two:REV", -10),
    row("d", "B10:RR:three", 5), row("e", "B10:RS:open", 100),
    row("f", "B10:RS:invalid", 100, 0),
    { ...row("g", "ignored", 100), strategyId: "NOT_ACTIVE" },
  ] }, now);
  assert.equal(result.outcomes.length, 3);
  assert.equal(result.outcomes.find(o => o.rule.endsWith("RESPINTA"))?.r, .75);
  assert.deepEqual(result.outcomes.find(o => o.rule.endsWith("RESPINTA"))?.movement,
    { samples: 3, maxFavorableR: 1, maxAdverseR: 0, maxGivebackR: 0.25 });
  assert.equal(result.outcomes.find(o => o.rule.endsWith("REVERSAL"))?.r, -1);
  assert.equal(result.outcomes.find(o => o.rule.endsWith("ROTTURA15"))?.r, .5);
  assert.equal(result.excluded, 2);
  assert.equal(result.sources[0].observations, 3);
});
