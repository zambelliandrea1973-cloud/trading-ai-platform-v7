import assert from "node:assert/strict";
import test from "node:test";
import { recordedBotPhaseKey } from "./recorded-bot-status.ts";

test("recorded bot states use central translated labels without changing source states", () => {
  const phase = "WAIT_DATA";
  assert.equal(recordedBotPhaseKey(phase), "bsp.fiveBrainsPaperWaitData");
  assert.equal(phase, "WAIT_DATA");
  assert.equal(recordedBotPhaseKey("WAIT_SESSION"), "bvp.phase.WAIT_SESSION");
  assert.equal(recordedBotPhaseKey("MONITORING"), "bvp.phase.MONITORING");
  assert.equal(recordedBotPhaseKey("PAUSED"), "bvp.phase.PAUSED");
  assert.equal(recordedBotPhaseKey("WAIT_SIGNAL"), "bsp.fiveBrainsPaperWaitSignal");
  assert.equal(recordedBotPhaseKey("WAIT_REFRESH"), "bvp.phase.WAIT_REFRESH");
  assert.equal(recordedBotPhaseKey(undefined), "botData.noCycle");
  assert.equal(recordedBotPhaseKey("UNKNOWN_NEW_STATE"), null);
  assert.equal(recordedBotPhaseKey("constructor"), null);
});
