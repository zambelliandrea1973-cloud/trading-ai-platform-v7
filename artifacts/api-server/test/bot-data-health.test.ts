import assert from "node:assert/strict";
import test from "node:test";
import { failedBotData, readBotDataHealth, verifiedBotData } from "../src/lib/bot-data-health";
import { GetBertoSimulationsResponse, GetAndrea9Response } from "@workspace/api-zod";

const at = "2026-11-09T12:00:00.000Z";
test("failed attempts retain the verified quote and first detection, recovery clears the issue", () => {
  const good = verifiedBotData({}, at, "MONITORING");
  const failure = failedBotData({ dataHealth: good }, "WAIT_QUOTE", new Date("2026-11-09T12:00:11Z"));
  const repeated = failedBotData({ dataHealth: failure }, "READ_TIMEOUT", new Date("2026-11-09T12:00:30Z"));
  assert.equal(repeated.lastVerifiedAt, at);
  assert.equal(repeated.operationalPhase, "MONITORING");
  assert.equal(repeated.issueSince, "2026-11-09T12:00:11.000Z");
  assert.equal(repeated.cause, "READ_TIMEOUT");
  const recovery = verifiedBotData({ dataHealth: repeated }, "2026-11-09T12:00:31Z", "MONITORING");
  assert.equal(recovery.issueSince, null);
  assert.equal(recovery.cause, null);
});

test("legacy attempts and mark clocks are not silently relabelled as verified quotes", () => {
  assert.deepEqual(readBotDataHealth({ lastCycleAt: at, lastMarkedAt: at }), {
    lastVerifiedAt: null, operationalPhase: null, issueSince: null, cause: null,
  });
  assert.equal(readBotDataHealth({ dataHealth: { lastVerifiedAt: "not a timestamp" } }).lastVerifiedAt, null);
});

test("published response contracts retain health evidence independently of scheduler clocks", () => {
  const dataHealth = failedBotData({ dataHealth: verifiedBotData({}, at, "MONITORING") }, "WAIT_QUOTE");
  // Inspect each contract path without fixtures for unrelated account or trade fields.
  const shape = GetBertoSimulationsResponse.shape;
  assert.deepEqual(shape.native.shape.dataHealth.parse(dataHealth), dataHealth);
  assert.deepEqual(shape.simulations.element.shape.dataHealth.parse(dataHealth), dataHealth);
  assert.deepEqual(shape.fiveBrains.unwrap().unwrap().shape.dataHealth.parse(dataHealth), dataHealth);
  assert.deepEqual(GetAndrea9Response.shape.dataHealth.parse(dataHealth), dataHealth);
});
