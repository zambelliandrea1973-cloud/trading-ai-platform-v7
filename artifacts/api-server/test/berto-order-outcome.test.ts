import assert from "node:assert/strict";
import { test } from "node:test";
import { bertoOrderOutcome } from "../src/lib/berto-order-outcome";
import { projectNativeOrder } from "../src/lib/berto-demo-report";
import { GetBertoDemoExecutionResponse } from "@workspace/api-zod";

test("expected protection refusals are not software errors", () => {
  for (const reason of ["BERTO native spread/chase limit exceeded.", "BERTO verified risk or available margin exceeded."]) {
    assert.equal(bertoOrderOutcome("REJECTED", reason), "RISK_BLOCK");
  }
  assert.equal(bertoOrderOutcome("REJECTED", "BERTO session is closed or unresolved."), "SESSION_WAIT");
  assert.equal(bertoOrderOutcome("REJECTED", "Terminal/account automated trading permission is disabled."), "PRECONDITION_BLOCK");
  assert.equal(bertoOrderOutcome("REJECTED", "Native broker preflight rejected the BERTO request."), "BROKER_REJECTION");
  assert.equal(bertoOrderOutcome("REJECTED", "BERTO intent expired before broker execution."), "TECHNICAL_ERROR");
});

test("never infer risk acceptance or known refusal from uncertain orders, IDs or numeric codes", () => {
  assert.equal(bertoOrderOutcome("UNCERTAIN", "BERTO native spread/chase limit exceeded."), "UNCERTAIN");
  assert.equal(bertoOrderOutcome("REJECTED", "7669"), "BROKER_REJECTION");
  assert.equal(bertoOrderOutcome("REJECTED", "MT5 retcode: 7669"), "BROKER_REJECTION");
  assert.equal(bertoOrderOutcome("OPEN", null), "NORMAL");
});

test("historical refusal evidence receives classification and survives the public response schema", () => {
  const at = new Date("2026-11-09T14:30:00Z");
  const order = projectNativeOrder({
    id: "7669", status: "REJECTED", accountId: "123", level: "6000", brokerOrderId: null,
    positionId: null, createdAt: at, updatedAt: at, error: null, fills: [],
    receipt: { reason: "BERTO native spread/chase limit exceeded." },
  } as Parameters<typeof projectNativeOrder>[0]);
  const report = GetBertoDemoExecutionResponse.parse({
    enabled: true, liveEnabled: false, phase: "MONITORING", message: "", error: null,
    activatedAt: at.toISOString(), lastCycleAt: at.toISOString(), currency: "EUR",
    closedTrades: 0, netProfit: null, orders: [order], failureKind: "READ_INTERRUPTION",
  });
  assert.equal(report.orders[0]!.outcomeKind, "RISK_BLOCK");
  assert.equal(report.orders[0]!.status, "REJECTED");
  assert.equal(report.closedTrades, 0);
  assert.equal(report.failureKind, "READ_INTERRUPTION");
});
