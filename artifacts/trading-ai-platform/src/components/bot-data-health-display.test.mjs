import assert from "node:assert/strict";
import test from "node:test";
import { botHealthDisplay } from "./bot-data-health.tsx";
import { bertoDataStatus } from "./berto-card-status.ts";
import { applyDisplayFreshness } from "../lib/display-freshness.ts";

const t0 = Date.parse("2026-11-11T12:00:00Z");
const scope = "owner|BERTO_8|PAPER|5000";
const at = new Date(t0 - 8000).toISOString();
const base = { phase: "MONITORING", enabled: true, hasOpen: true, stale: false,
  now: t0, dataHealth: { lastVerifiedAt: at, operationalPhase: "MONITORING", issueSince: null, cause: null } };
const failed = (time, proof = at) => ({ ...base, now: time, phase: "WAIT_DATA",
  dataHealth: { ...base.dataHealth, lastVerifiedAt: proof, cause: "READ_TIMEOUT" } });

test("health and metric labels use the same 15-second receipt deadline", () => {
  const initial = botHealthDisplay(null, base, scope, 1);
  const metric = applyDisplayFreshness(null, scope, {
    pnl: { value: 10, at, stale: false },
  }, t0, {}, 1);
  for (const elapsed of [3000, 14999, 15000, 16000]) {
    const health = botHealthDisplay(initial.state, failed(t0 + elapsed), scope, 2).health;
    const value = applyDisplayFreshness(metric.state, scope, {
      pnl: { value: 11, at, stale: true },
    }, t0 + elapsed, {}, 2).view.pnl;
    assert.equal(health.blocked, value.stale);
    assert.equal(health.key, elapsed < 15000 ? "botHealth.displayVerified" : "botHealth.managementSuspended");
  }
  assert.equal(bertoDataStatus({ ...base, now: t0 + 2001 }).blocked, true,
    "underlying ten-second operational check is unchanged");
});

test("new verified data restarts health timing; contact and stale revisions do not", () => {
  let r = botHealthDisplay(null, base, scope, 1);
  r = botHealthDisplay(r.state, failed(t0 + 3000), scope, 2);
  r = botHealthDisplay(r.state, { ...base, now: t0 + 12000,
    dataHealth: { ...base.dataHealth, lastVerifiedAt: new Date(t0 + 11000).toISOString() } }, scope, 3);
  r = botHealthDisplay(r.state, failed(t0 + 20000, new Date(t0 + 12000).toISOString()), scope, 4);
  assert.equal(r.health.key, "botHealth.displayVerified");
  r = botHealthDisplay(r.state, failed(t0 + 26999), scope, 5);
  assert.equal(r.health.blocked, false);
  assert.equal(botHealthDisplay(r.state, failed(t0 + 27000), scope, 6).health.blocked, true);
});

test("serious faults, unverified history and another owner never borrow visual freshness", () => {
  const initial = botHealthDisplay(null, base, scope, 1);
  assert.equal(botHealthDisplay(initial.state, { ...failed(t0 + 3000), error: true }, scope, 2).health.key, "botHealth.error");
  assert.equal(botHealthDisplay(null, failed(t0 + 3000), scope, 2).health.blocked, true);
  assert.equal(botHealthDisplay(initial.state, failed(t0 + 3000), "other|BERTO_8|PAPER", 2).health.blocked, true);
  assert.equal(botHealthDisplay(null, { ...base, dataHealth: undefined }, scope, 1).health.key, "botHealth.unrecorded");
});

test("scheduled waits and OFF keep their dedicated labels", () => {
  const initial = botHealthDisplay(null, base, scope, 1);
  const scheduled = { ...base, hasOpen: false, phase: "WAIT_SESSION", marketStatus: "CLOSED", now: t0 + 3000 };
  assert.equal(botHealthDisplay(initial.state, scheduled, scope, 2).health.key, "botHealth.scheduled");
  assert.equal(botHealthDisplay(initial.state, { ...scheduled, enabled: false, phase: "PAUSED" }, scope, 2).health.key, "botHealth.inactive");
});
