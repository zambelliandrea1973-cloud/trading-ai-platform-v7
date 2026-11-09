import assert from "node:assert/strict";
import { test } from "node:test";
import { bertoReadRecovery, bertoReadFailureKind } from "../src/lib/berto-transport-recovery";
import { BrokerUnavailableError } from "../src/lib/broker/contract";
import { Mt5OutboundService, OutboundReadTimeoutError, OutboundRequestError, OutboundReadHttpError,
  type Mt5OutboundStore } from "../src/lib/broker/outbound-store";

test("only two failed native reads get a quick retry, then normal backoff resumes", () => {
  const failure = new OutboundReadTimeoutError("symbols?accountId=fixture");
  assert.deepEqual(bertoReadRecovery(failure, undefined), { attempts: 1, quick: true });
  assert.deepEqual(bertoReadRecovery(failure, 1), { attempts: 2, quick: true });
  assert.deepEqual(bertoReadRecovery(failure, 2), { attempts: 3, quick: false });
  assert.deepEqual(bertoReadRecovery(failure, 3), { attempts: 3, quick: false });
  assert.deepEqual(bertoReadRecovery(new BrokerUnavailableError("read failed", failure), 0),
    { attempts: 1, quick: true });
  assert.equal(failure.endpoint, "symbols");
});

test("uncertain orders, generic failures, protocol rejection and background reads never get quick retries", () => {
  for (const error of [
    new OutboundRequestError("Outbound bridge response timed out.", 503),
    new OutboundRequestError("Bridge read endpoint returned HTTP 403.", 503),
    new Error("Outbound bridge response timed out."),
    new BrokerUnavailableError("Native account not verified"),
    new OutboundReadTimeoutError("simulation/market-data?symbol=US500"),
  ]) assert.deepEqual(bertoReadRecovery(error, 1), { attempts: 0, quick: false });
});

test("temporary read interruptions retry automatically without retrying authorization or execution", () => {
  for (const status of [408, 410, 429, 500, 502, 503, 504]) {
    const error = new BrokerUnavailableError("Read failed", new OutboundReadHttpError("berto/state", status));
    assert.deepEqual(bertoReadRecovery(error, 0), { attempts: 1, quick: true });
    assert.deepEqual(bertoReadRecovery(error, 2), { attempts: 3, quick: false });
    assert.equal(bertoReadFailureKind(error), "READ_INTERRUPTION");
  }
  for (const status of [400, 401, 403, 404, 409]) {
    const error = new OutboundReadHttpError("berto/state", status);
    assert.deepEqual(bertoReadRecovery(error, 0), { attempts: 0, quick: false });
    assert.equal(bertoReadFailureKind(error), "OTHER");
  }
  assert.equal(bertoReadFailureKind(new OutboundReadTimeoutError("berto/state")), "READ_TIMEOUT");
  assert.equal(bertoReadFailureKind(new OutboundReadHttpError("berto/execute", 410)), "OTHER");
});

test("a read HTTP 410 keeps its endpoint and upstream status after one bounded fresh read", async () => {
  let enqueued = 0;
  const now = new Date();
  const store = {
    async enqueue(_device: string, path: string, expiresAt: Date) {
      enqueued++;
      return { id: "expired-fixture", path, expiresAt };
    },
    async getCommand() { return { status: "completed", statusCode: 410, body: {} }; },
  } as unknown as Mt5OutboundStore;
  await assert.rejects(new Mt5OutboundService(store, () => now).request("pc", "berto/state", 10000),
    (error: unknown) => error instanceof OutboundReadHttpError &&
      error.endpoint === "berto/state" && error.bridgeStatusCode === 410);
  assert.equal(enqueued, 2, "one fresh read only; a second refusal cannot cause a retry flood");
});

function delayedRead(delay: number) {
  let clock = Date.parse("2026-10-22T14:00:00Z"), expired = false;
  const started = clock;
  const store = {
    async enqueue(_device: string, path: string, expiresAt: Date) {
      return { id: "fixture-command", path, expiresAt };
    },
    async getCommand() {
      return { status: clock - started >= delay ? "completed" : "claimed",
        statusCode: 200, body: { nativeEvidence: true } };
    },
    async expireCommand() { expired = true; },
  } as unknown as Mt5OutboundStore;
  return { service: new Mt5OutboundService(store, () => new Date(clock),
    async ms => { clock += ms; }), expired: () => expired };
}

test("outbound read can wait eight seconds for transport without changing the native evidence", async () => {
  const fixture = delayedRead(8000);
  assert.deepEqual(await fixture.service.request("fixture-pc", "symbols?accountId=fixture", 10000),
    { nativeEvidence: true });
  assert.equal(fixture.expired(), false);
});

test("a genuine read timeout is typed and expires the command without resubmission", async () => {
  const fixture = delayedRead(11000);
  await assert.rejects(fixture.service.request("fixture-pc", "symbols?accountId=fixture", 10000),
    (error: unknown) => error instanceof OutboundReadTimeoutError && error.endpoint === "symbols");
  assert.equal(fixture.expired(), true);
});
