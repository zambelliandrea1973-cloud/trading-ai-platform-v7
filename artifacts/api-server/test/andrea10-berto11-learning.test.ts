import test from "node:test";
import assert from "node:assert/strict";
import { scaleAndrea10PaperSize } from "../src/lib/andrea10/service";

const base = { volume: 0.17, riskAmount: 85 } as ReturnType<typeof import("../src/lib/andrea10/engine").size>;

test("BERTO11 can only reduce ANDREA10 US500 PAPER size and risk", () => {
  const scaled = scaleAndrea10PaperSize(base, 0.5, 0.01, 0.01);
  assert.deepEqual(scaled, { volume: 0.08, riskAmount: 40 });
  assert.deepEqual(scaleAndrea10PaperSize(base, 1, 0.01, 0.01), base);
});

test("a learned size below the broker minimum blocks the PAPER entry", () => {
  assert.equal(scaleAndrea10PaperSize({ volume: 0.01, riskAmount: 5, entry: 10, stop: 9, target: 12 },
    0.5, 0.01, 0.01), null);
});
