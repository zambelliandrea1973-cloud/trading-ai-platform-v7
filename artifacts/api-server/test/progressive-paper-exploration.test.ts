import test from "node:test";
import assert from "node:assert/strict";
import { newLearningState, type RuleOutcome } from "../src/lib/adaptive-paper-learning";
import { explorePaper } from "../src/lib/progressive-paper-exploration";
const now = "2026-11-09T12:00:00.000Z";
const result = (rule: string, r: number, id = rule): RuleOutcome => ({
  id, rule, r, symbol: "US500", side: "buy", kind: "COUNTERFACTUAL",
  openedAt: "2026-11-09T10:00:00.000Z", closedAt: "2026-11-09T11:00:00.000Z",
});
test("PAPER explores immediately, preserves polling stability and rotates on a new H1 without any closed trade", () => {
  const state = newLearningState(now);
  explorePaper(state, [], now);
  assert.equal(state.phase, "EXPLORING");
  assert.equal(state.profile, "responsive");
  assert.equal(state.riskMultiplier, .5);
  const before = JSON.stringify(state);
  explorePaper(state, [], "2026-11-09T12:00:30.000Z");
  assert.equal(JSON.stringify(state), before);
  explorePaper(state, [], "2026-11-09T13:00:00.000Z");
  assert.equal(state.profile, "baseline");
  assert.equal(state.phase, "EXPLORING");
});
test("small positive and negative samples already affect risk, without being certified", () => {
  const positive = newLearningState(now), negative = newLearningState(now);
  explorePaper(positive, [result("BERTO_VARIANT_2", 1)], now);
  explorePaper(negative, [result("BERTO_VARIANT_2", -1)], now);
  assert.ok(positive.riskMultiplier > .5);
  assert.ok(negative.riskMultiplier < .5);
  assert.equal(positive.phase, "EXPLORING");
  assert.equal(negative.phase, "EXPLORING");
  const own = newLearningState(now);
  own.outcomes = [result("responsive", -2)];
  explorePaper(own, [], now);
  assert.notEqual(own.profile, "responsive", "A loss reduces preference before any large sample exists");
});
test("future outcomes, duplicates and corrected results cannot leak or inflate learning", () => {
  const state = newLearningState(now);
  const future = { ...result("responsive", 100), closedAt: "2026-11-10T11:00:00.000Z" };
  state.outcomes = [future];
  explorePaper(state, [], now);
  assert.equal(state.exploration!.scores.find(s => s.profile === "responsive")!.observations, 0);
  state.outcomes = [result("responsive", 1), result("responsive", 1)];
  explorePaper(state, [], now);
  assert.equal(state.exploration!.scores.find(s => s.profile === "responsive")!.observations, 1);
  const before = state.exploration!.fingerprint;
  state.outcomes = [result("responsive", -1)];
  explorePaper(state, [], now);
  assert.notEqual(state.exploration!.fingerprint, before);
  assert.equal(state.exploration!.scores.find(s => s.profile === "responsive")!.meanR, -1);
});
test("experimental exploration never overrides safety blocks, certified rules or risk ceilings", () => {
  for (const flag of ["disabled", "blocked", "validated"]) {
    const state = newLearningState(now);
    if (flag === "disabled") state.enabled = false;
    if (flag === "blocked") state.entryBlocked = true;
    if (flag === "validated") state.phase = "VALIDATED";
    const before = JSON.stringify(state);
    explorePaper(state, [result("BERTO_VARIANT_2", 1000000)], now);
    assert.equal(JSON.stringify(state), before);
  }
  for (const r of [-1000000, 1000000]) {
    const state = newLearningState(now);
    explorePaper(state, [result("BERTO_VARIANT_2", r)], now);
    assert.ok(state.riskMultiplier >= .25 && state.riskMultiplier <= 1);
  }
});
