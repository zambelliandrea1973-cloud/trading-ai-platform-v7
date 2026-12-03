import assert from "node:assert/strict";
import test from "node:test";
import { buildAndrea10Control, buildAndrea10PaperControl } from "./andrea10-control.ts";

test("PAPER start uses the visible cost model without a confirmation dialog", () => {
  assert.deepEqual(buildAndrea10PaperControl("5", "2"), {
    mode: "SIMULATION",
    commissionPerLot: 5,
    slippagePoints: 2,
  });
});

test("PAPER start rejects invalid costs instead of silently using zero", () => {
  assert.throws(() => buildAndrea10PaperControl("", "2"), /EXPLICIT_COST_MODEL_REQUIRED/);
});

test("DEMO start still requires explicit acknowledgement", () => {
  assert.throws(
    () => buildAndrea10Control("DEMO", false, true, "5", "2"),
    /EXPLICIT_CONFIRMATION_REQUIRED/,
  );
});
