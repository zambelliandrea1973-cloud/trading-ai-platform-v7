import assert from "node:assert/strict";
import test from "node:test";
import type { BotOperationChannel } from "@workspace/api-client-react";
import { botOperationSourceIssue, botToggleIsDisabled, currentBotOperation } from "./bot-operation-evidence";

test("active display expires on the quote clock even between successful polls", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const channel: BotOperationChannel = {
    channel: "PAPER", phase: "ACTIVE", strategyPhase: "MONITORING", enabled: true, reason: null,
    lastCycleAt: new Date(now).toISOString(), lastVerifiedAt: new Date(now).toISOString(),
    recordedTerminal: "MT4", sourceStatus: "ALIGNED", actions: ["start", "pause"], pauseBehavior: "MANAGE_EXPOSURE",
  };
  assert.equal(currentBotOperation(channel, now + 10_000).phase, "ACTIVE");
  assert.equal(currentBotOperation(channel, now + 10_001).phase, "UNVERIFIED");
  assert.equal(channel.phase, "ACTIVE");
  assert.equal(currentBotOperation({ ...channel, lastVerifiedAt: null }, now).phase, "UNVERIFIED");
  assert.equal(currentBotOperation({ ...channel, lastVerifiedAt: new Date(now + 2_000).toISOString() }, now).phase, "UNVERIFIED");
  assert.equal(currentBotOperation({ ...channel, lastCycleAt: new Date(now - 91_000).toISOString() }, now).phase, "UNVERIFIED");
  assert.equal(currentBotOperation({ ...channel, phase: "WAITING" }, now + 60_000).phase, "WAITING");
});

test("start and pause controls disable only the action that conflicts with a known state", () => {
  assert.equal(botToggleIsDisabled("start", true), true);
  assert.equal(botToggleIsDisabled("pause", true), false);
  assert.equal(botToggleIsDisabled("start", false), false);
  assert.equal(botToggleIsDisabled("pause", false), true);
  assert.equal(botToggleIsDisabled("start", null), false);
  assert.equal(botToggleIsDisabled("pause", null), false);
});

test("source explanations require explicit errors rather than guessing from a phase", () => {
  assert.equal(botOperationSourceIssue("HTTP 409 · WAIT_DATA: bridge Axi MT4 non connesso."), "mt4Data");
  assert.equal(botOperationSourceIssue("WAIT_MAPPING: collega un solo conto Axi MT4 DEMO al profilo."), "mapping");
  assert.equal(botOperationSourceIssue("WAIT_DATA: candele mancanti"), "data");
  for (const reason of [null, "", "MONITORING", "Non avviata", "In attesa apertura sessione", "HTTP 500"]) {
    assert.equal(botOperationSourceIssue(reason), null);
  }
});
