import assert from "node:assert/strict";
import test from "node:test";
import { shouldAutoStartFiveBrains } from "../src/lib/fiveBrainsEnrollment";

test("Five Brains resumes legacy idle books but honors an explicit current pause", () => {
  assert.equal(shouldAutoStartFiveBrains(undefined), true);
  assert.equal(shouldAutoStartFiveBrains({ enabled: true, reason: null }), false);
  assert.equal(shouldAutoStartFiveBrains({ enabled: false, reason: "Simulazione in pausa; storico conservato." }), true);
  assert.equal(shouldAutoStartFiveBrains({ enabled: false, reason: "Pausa manuale Five Brains; storico conservato." }), false);
});
