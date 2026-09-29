import assert from "node:assert/strict";
import test from "node:test";
import {
  scheduledEntitlementGrants,
  scheduledWindowKey,
  validateDemoCycleScheduleInput,
  type DemoCycleScheduleInput,
} from "../src/lib/strategyDemoScheduler";

const schedule: DemoCycleScheduleInput = {
  enabled: true,
  accountId: "demo-account",
  symbol: "US500",
  from: "2025-06-03T13:30:00.000Z",
  to: "2025-06-03T19:59:00.000Z",
  sessionDate: "2025-06-03",
  previousSessionDate: "2025-06-02",
  previousSessionKind: "REGULAR",
  previousSessionFrom: "2025-06-02T13:30:00.000Z",
  previousSessionTo: "2025-06-02T19:59:00.000Z",
  sessionKind: "REGULAR",
  intervalSeconds: 60,
};

test("scheduled DEMO cycles require explicit session and prior-session UTC windows", () => {
  assert.doesNotThrow(() => validateDemoCycleScheduleInput("user-1", schedule));
  assert.throws(() => validateDemoCycleScheduleInput("user-1", {
    ...schedule,
    previousSessionFrom: "",
  }), /valid explicit UTC previousSessionFrom/i);
  assert.throws(() => validateDemoCycleScheduleInput("user-1", {
    ...schedule,
    sessionKind: "INFERRED" as unknown as DemoCycleScheduleInput["sessionKind"],
  }), /sessionKind must be REGULAR or HALF_DAY/i);
  assert.throws(() => validateDemoCycleScheduleInput("user-1", {
    ...schedule,
    previousSessionKind: "INFERRED" as unknown as DemoCycleScheduleInput["previousSessionKind"],
  }), /previousSessionKind must be REGULAR or HALF_DAY/i);
});

test("scheduled cycle entitlements fail closed for missing or revoked grants", () => {
  assert.deepEqual(scheduledEntitlementGrants([true, false]), {
    BERTO_GOLDEN_SETUP: true,
    FIVE_BRAINS_STRATEGY: false,
  });
  assert.deepEqual(scheduledEntitlementGrants([]), {
    BERTO_GOLDEN_SETUP: false,
    FIVE_BRAINS_STRATEGY: false,
  });
});

test("scheduled window identity changes only for a newly explicit session/window", () => {
  assert.equal(scheduledWindowKey(schedule), scheduledWindowKey({ ...schedule }));
  assert.notEqual(
    scheduledWindowKey(schedule),
    scheduledWindowKey({ ...schedule, sessionDate: "2025-06-04", from: "2025-06-04T13:30:00.000Z" }),
  );
  assert.notEqual(
    scheduledWindowKey(schedule),
    scheduledWindowKey({ ...schedule, previousSessionKind: "HALF_DAY" }),
  );
});