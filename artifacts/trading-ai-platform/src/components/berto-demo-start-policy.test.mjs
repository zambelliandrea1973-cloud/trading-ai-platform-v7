import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { bertoDemoStartPolicy } from "./berto-demo-start-policy.ts";

const state = (overrides = {}) => bertoDemoStartPolicy({
  enabled: true, phase: "WAIT_DATA", unresolved: false, queryError: false, pending: false, ...overrides,
});

test("an authorized DEMO in WAIT_DATA recovers without a start button or renewed consent", () => {
  assert.deepEqual(state(), { showStart: false, resume: false, recovering: true, canStart: false });
  assert.equal(state({ unresolved: true }).canStart, false);
  assert.equal(state({ queryError: true }).recovering, true);
});

test("every enabled phase suppresses start and resume authorization", () => {
  for (const phase of ["WAIT_DATA", "WAIT_QUOTE", "WAIT_SESSION", "MONITORING", "PAUSING", "RECONCILING", "PAUSED"]) {
    const result = state({ phase });
    assert.equal(result.showStart, false, phase);
    assert.equal(result.canStart, false, phase);
    assert.equal(result.resume, false, phase);
  }
});

test("a genuinely disabled DEMO retains initial start and restart confirmation eligibility", () => {
  for (const phase of ["NOT_STARTED", "PAUSED", "WAIT_DATA"]) {
    const result = state({ enabled: false, phase });
    assert.equal(result.showStart, true);
    assert.equal(result.canStart, true);
    assert.equal(result.recovering, false);
    assert.equal(result.resume, phase === "WAIT_DATA");
  }
});

test("missing data, reconciliation, query failures and pending requests cannot authorize a start", () => {
  assert.equal(bertoDemoStartPolicy().canStart, false);
  assert.equal(bertoDemoStartPolicy().showStart, false);
  for (const overrides of [{ unresolved: true }, { queryError: true }, { pending: true }, { phase: "RECONCILING" }]) {
    assert.equal(state({ enabled: false, ...overrides }).canStart, false);
  }
});

test("polling from stopped to enabled suppresses an obsolete open confirmation", () => {
  assert.equal(state({ enabled: false, phase: "PAUSED" }).canStart, true);
  assert.equal(state({ enabled: true }).canStart, false);
  const panel = readFileSync(new URL("./berto-demo-execution-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /startPolicy\.showStart && <button/);
  assert.match(panel, /consent && startPolicy\.canStart &&/);
  assert.match(panel, /if \(!startPolicy\.canStart\) \{ setConsent\(false\); setChecked\(false\); \}/);
  assert.match(panel, /action === "start" && \(!startPolicy\.canStart \|\| !consent \|\| !checked\)/);
  assert.match(panel, /startPolicy\.recovering \? "bde\.autoRecoveryHelp" : "bde\.resumeHelp"/);
});
