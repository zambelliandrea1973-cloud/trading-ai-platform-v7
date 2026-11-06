import assert from "node:assert/strict";
import test from "node:test";
import { db, bertoDemoRunsTable as runs } from "@workspace/db";
import { getBertoDemoReport } from "../src/lib/berto-demo-report";
import { MT5_HEALTH_MESSAGES } from "../src/lib/broker/mt5-health-diagnostic";
import { GetBertoDemoExecutionResponse } from "@workspace/api-zod";

test("persisted health diagnostics are safe, allowlisted, and disappear after recovery", async t => {
  const privateText = "private device/account/path/token must not be returned";
  let error: string | null = privateText;
  let code: unknown = "READ_TIMEOUT";
  t.mock.method(db, "select", (() => ({
    from: (table: unknown) => ({
      where: () => {
        const result = Promise.resolve(table === runs ? [{
          enabled: true, activatedAt: new Date("2026-11-06T14:00:00Z"), lastCycleAt: null,
          accountId: "fixture", error,
          state: { phase: "WAIT_DATA", lastBrokerFailure: {
            kind: code === "READ_TIMEOUT" ? "READ_TIMEOUT" : "OTHER", healthDiagnostic: code,
            at: "2026-11-06T14:00:00Z", message: privateText, payload: { token: privateText },
          } },
        }] : []);
        return Object.assign(result, { orderBy: () => result });
      },
    }),
  })) as unknown as typeof db.select);
  for (code of Object.keys(MT5_HEALTH_MESSAGES)) {
    const report = GetBertoDemoExecutionResponse.parse(await getBertoDemoReport("fixture"));
    assert.equal(report.healthDiagnostic, code);
    assert.equal(report.error, MT5_HEALTH_MESSAGES[code as keyof typeof MT5_HEALTH_MESSAGES]);
    assert.ok(!JSON.stringify(report).includes(privateText));
    assert.equal(report.enabled, true);
    assert.equal(report.liveEnabled, false);
    error = null;
    const recovered = await getBertoDemoReport("fixture");
    assert.equal(recovered.healthDiagnostic, null, "old evidence must not survive a successful cycle as a current failure");
    assert.equal(recovered.failureKind, null);
    assert.equal(recovered.error, null);
    error = privateText;
  }
  for (code of ["__proto__", "constructor", "account=private", {}]) {
    assert.equal((await getBertoDemoReport("fixture")).healthDiagnostic, null);
  }
});
