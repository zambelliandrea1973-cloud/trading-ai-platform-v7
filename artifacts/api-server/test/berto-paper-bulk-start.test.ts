import assert from "node:assert/strict";
import test from "node:test";
import { startPaperMethods } from "../src/lib/berto-paper-bulk-start";

test("bulk PAPER start attempts every method even when one source fails", async () => {
  const attempted: string[] = [];
  const result = await startPaperMethods(["MT5-A", "MT4-B", "MT5-C"], async (method) => {
    attempted.push(method);
    if (method === "MT4-B") throw new Error("bridge offline");
  });
  assert.deepEqual(attempted, ["MT5-A", "MT4-B", "MT5-C"]);
  assert.equal(result.attempted, 3);
  assert.equal(result.started, 2);
  assert.deepEqual(result.failures, [{ method: "MT4-B", reason: "bridge offline" }]);
});

test("bulk PAPER start reports a complete success without failures", async () => {
  const result = await startPaperMethods(["A", "B"], async () => {});
  assert.deepEqual(result, { attempted: 2, started: 2, failures: [] });
});
