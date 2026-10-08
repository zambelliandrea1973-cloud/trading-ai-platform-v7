import assert from "node:assert/strict";
import test from "node:test";
import {
  requireFlatNativeState, requireOnlineDemoDevice, requirePausedExecution, resolveExecutionDevice,
} from "../src/lib/broker/execution-device-policy";

const now = new Date("2026-10-08T12:00:00Z");
const laptop = { deviceId: "laptop", status: "paired", lastSeenAt: now };
const desktop = { deviceId: "desktop", status: "paired", lastSeenAt: now };
const account = { accountEnvironment: "DEMO", accountIdentityVerified: true, terminalType: "MT5", externalAccountId: "12345" };

test("legacy single device remains usable without choosing again", () => {
  assert.equal(resolveExecutionDevice([laptop], null), laptop);
});
test("two PCs require explicit selection, which remains sticky even offline", () => {
  assert.equal(resolveExecutionDevice([laptop, desktop], null), undefined);
  assert.equal(resolveExecutionDevice([laptop, desktop], "desktop"), desktop);
  const offline = { ...desktop, lastSeenAt: null };
  assert.equal(resolveExecutionDevice([laptop, offline], "desktop"), offline);
});
test("foreign, missing or revoked selection cannot silently use the other PC", () => {
  assert.equal(resolveExecutionDevice([laptop], "foreign"), undefined);
  assert.equal(resolveExecutionDevice([laptop, { ...desktop, status: "revoked" }], "desktop"), undefined);
});
test("confirmed pause with no unresolved orders permits switching", () => {
  assert.doesNotThrow(() => requirePausedExecution({ enabled: false, state: { phase: "PAUSED" }, leaseUntil: null }, false, false, now));
  assert.doesNotThrow(() => requirePausedExecution(undefined, false, false, now));
});
test("enabled, pausing, reconciling, unknown or leased run blocks switching", () => {
  for (const run of [
    { enabled: true, state: { phase: "PAUSED" }, leaseUntil: null },
    { enabled: false, state: { phase: "PAUSING" }, leaseUntil: null },
    { enabled: false, state: { phase: "RECONCILING" }, leaseUntil: null },
    { enabled: false, state: {}, leaseUntil: null },
    { enabled: false, state: { phase: "PAUSED" }, leaseUntil: new Date(now.getTime() + 1000) },
  ]) assert.throws(() => requirePausedExecution(run, false, false, now));
});
test("unresolved broker orders or commands block switching even when paused", () => {
  assert.throws(() => requirePausedExecution(undefined, true, false, now));
  assert.throws(() => requirePausedExecution(undefined, false, true, now));
});
test("only a recently responding and identity-verified MT5 DEMO PC is accepted", () => {
  assert.doesNotThrow(() => requireOnlineDemoDevice(desktop, account, now));
  for (const device of [{ ...desktop, lastSeenAt: null },
    { ...desktop, lastSeenAt: new Date(now.getTime() - 30_001) },
    { ...desktop, lastSeenAt: new Date(now.getTime() + 5001) },
  ]) assert.throws(() => requireOnlineDemoDevice(device, account, now));
  for (const invalid of [
    { ...account, accountEnvironment: "REAL" }, { ...account, accountEnvironment: "UNKNOWN" },
    { ...account, accountIdentityVerified: false }, { ...account, terminalType: "MT4" },
    { ...account, externalAccountId: undefined },
  ]) assert.throws(() => requireOnlineDemoDevice(desktop, invalid, now));
});

test("native proof must be fresh, same-account DEMO and flat, including orphaned orders", () => {
  const state = { accountId: "12345", environment: "DEMO", observedAt: now.toISOString(), orders: [], positions: [] };
  assert.doesNotThrow(() => requireFlatNativeState(state, "12345", now));
  for (const invalid of [
    null, {}, { ...state, accountId: "other" }, { ...state, environment: "REAL" },
    { ...state, observedAt: "invalid" },
    { ...state, observedAt: new Date(now.getTime() - 15_001).toISOString() },
    { ...state, orders: [{}] }, { ...state, positions: [{}] },
    { ...state, orders: undefined },
  ]) assert.throws(() => requireFlatNativeState(invalid, "12345", now));
});
