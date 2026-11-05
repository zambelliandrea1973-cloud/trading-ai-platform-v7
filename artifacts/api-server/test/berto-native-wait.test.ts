import assert from "node:assert/strict";
import test from "node:test";
import { localUtc } from "../src/lib/guide-strategies";
import { deferBertoEntryRead } from "../src/lib/berto-native-wait";

const rome = (date: string, time: string) => new Date(localUtc(date, time));

test("native entry-only work parks before the first terminal request and keeps its actual wake time", async () => {
  let terminalReads = 0;
  let exposureChecks = 0;
  let parkedAt: Date | undefined;
  const stopped = await deferBertoEntryRead({
    strategyId: "BERTO_GOLDEN_SETUP", enabled: true, now: rome("2026-11-05", "14:00"),
  }, {
    hasExposure: async () => { exposureChecks++; return false; },
    park: async deferral => { parkedAt = deferral.wakeAt; },
  });
  if (!stopped) terminalReads++;
  assert.equal(terminalReads, 0);
  assert.equal(exposureChecks, 1);
  assert.equal(parkedAt?.toISOString(), rome("2026-11-05", "15:30").toISOString());
});

test("pending, open and uncertain broker effects must not be parked outside the session", async () => {
  for (const status of ["PENDING", "OPEN", "SUBMITTING", "UNCERTAIN"]) {
    const stopped = await deferBertoEntryRead({
      strategyId: "BERTO_GOLDEN_SETUP", enabled: true, now: rome("2026-11-05", "23:00"),
    }, {
      hasExposure: async () => ["PENDING", "OPEN", "SUBMITTING", "UNCERTAIN"].includes(status),
      park: async () => { assert.fail("Reconciliation must remain available."); },
    });
    assert.equal(stopped, false, status);
  }
});

test("the exact opening boundary resumes work; pauses still reach reconciliation", async () => {
  for (const input of [
    { enabled: true, now: rome("2026-11-05", "15:30") },
    { enabled: false, now: rome("2026-11-05", "14:00") },
  ]) {
    assert.equal(await deferBertoEntryRead({ strategyId: "BERTO_GOLDEN_SETUP", ...input }, {
      hasExposure: async () => { assert.fail("No idle-session check needed."); },
      park: async () => { assert.fail("Do not park active/pausing work."); },
    }), false);
  }
});

test("failure to verify the ledger never permits a scheduled park", async () => {
  await assert.rejects(deferBertoEntryRead({
    strategyId: "BERTO_GOLDEN_SETUP", enabled: true, now: rome("2026-11-05", "14:00"),
  }, {
    hasExposure: async () => { throw new Error("ledger unavailable"); },
    park: async () => { assert.fail("Unknown exposure must not be declared idle."); },
  }), /ledger unavailable/);
});
