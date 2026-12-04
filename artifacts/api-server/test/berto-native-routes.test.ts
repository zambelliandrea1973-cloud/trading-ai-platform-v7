import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import express from "express";
import test from "node:test";
import { GetBertoDemoExecutionResponse, GetBertoMt4ConnectionResponse, ReviewBertoDemoSessionResponse } from "@workspace/api-zod";
import { createBertoDemoRouter } from "../src/routes/berto-demo";

type Dependencies = Parameters<typeof createBertoDemoRouter>[0];
const report = {
  enabled: false, liveEnabled: false as const, phase: "NOT_STARTED", message: "Not started", error: null,
  activatedAt: null, lastCycleAt: null, currency: null, closedTrades: 0, netProfit: null, orders: [],
};

async function withApi(deps: Dependencies, check: (url: string) => Promise<void>) {
  const app = express().use(express.json()).use(createBertoDemoRouter(deps));
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test listener.");
    await check(`http://127.0.0.1:${address.port}/strategy-demo/berto-execution`);
  } finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
}

const post = (action: unknown) => ({ method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(action) });

test("owner HTTP response preserves each allowlisted MT5 diagnostic without enabling execution", async () => {
  for (const healthDiagnostic of ["READ_TIMEOUT", "CLOCK_SKEW", "HEARTBEAT_STALE", "PROTOCOL_INVALID", "HEALTH_UNAVAILABLE"] as const) {
    await withApi({
      resolveUser: () => "authenticated-owner", entitled: async () => true,
      report: async () => ({ ...report, enabled: true, phase: "WAIT_DATA",
        error: "Safe server text", healthDiagnostic,
        failureKind: healthDiagnostic === "READ_TIMEOUT" ? "READ_TIMEOUT" : "OTHER" }),
      start: async () => { assert.fail("GET must never authorize execution"); },
    }, async url => {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      const body = GetBertoDemoExecutionResponse.parse(await response.json());
      assert.equal(body.healthDiagnostic, healthDiagnostic);
      assert.equal(body.failureKind, healthDiagnostic === "READ_TIMEOUT" ? "READ_TIMEOUT" : "OTHER");
      assert.equal(body.liveEnabled, false);
      assert.equal(body.enabled, true);
    });
  }
});

test("native control denies anonymous and unentitled requests before reads or broker effects", async () => {
  let touched = 0;
  const deps = { resolveUser: () => undefined, entitled: async () => false,
    report: async () => { touched++; return report; }, start: async () => { touched++; } };
  await withApi(deps, async url => {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, post({ action: "start" }))).status, 401);
  });
  await withApi({ ...deps, resolveUser: () => "owner" }, async url => {
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url, post({ action: "start" }))).status, 403);
  });
  assert.equal(touched, 0);
});

test("native history review is owner-scoped and cannot start or stop execution", async () => {
  let effects = 0, reads = 0;
  const review = async (owner: string) => {
    reads++;
    assert.equal(owner, "owner");
    return {
      sessionDate: "2026-10-12", reviewedAt: "2026-10-13T05:00:00Z", source: "NATIVE_MT5" as const,
      parameterCompatible: true, parameterErrors: [], complete: false, expectedCandles: 385,
      receivedCandles: 0, nativeLow: null, nativeHigh: null, lastNativeCandle: null, direction: "SHORT", levels: [],
    };
  };
  for (const authorized of [false, true]) {
    await withApi({ resolveUser: () => "owner", entitled: async () => authorized,
      review, start: async () => { effects++; }, stop: async () => { effects++; } }, async url => {
      const response = await fetch(`${url}/review`, post({ userId: "another", action: "start" }));
      assert.equal(response.status, authorized ? 200 : 403);
      if (authorized) assert.equal(ReviewBertoDemoSessionResponse.parse(await response.json()).source, "NATIVE_MT5");
    });
  }
  await withApi({ resolveUser: () => undefined, review }, async url => {
    assert.equal((await fetch(`${url}/review`, post({}))).status, 401);
  });
  assert.equal(reads, 1);
  assert.equal(effects, 0);
});

test("MT4 read check is independent, owner-scoped, and refresh bypasses cached status", async () => {
  let cachedReads = 0, freshReads = 0;
  const report = {
    status: "UNAVAILABLE" as const, reason: "BRIDGE_UNAVAILABLE" as const, observedAt: null,
    currency: null, openPositions: null, closedTrades: null, netProfit: null, trades: [],
    historyComplete: false,
    monthly: { complete: false, closedTrades: null, netProfit: null },
    yearly: { complete: false, closedTrades: null, netProfit: null },
  };
  await withApi({
    resolveUser: () => "authenticated-owner",
    entitled: async () => true,
    mt4Report: async owner => { assert.equal(owner, "authenticated-owner"); cachedReads++; return report; },
    checkMt4Report: async owner => { assert.equal(owner, "authenticated-owner"); freshReads++; return report; },
    report: async () => { assert.fail("MT4 checks must not read or alter the MT5 execution report"); return report as never; },
    start: async () => { assert.fail("MT4 checks must never start broker execution"); },
  }, async url => {
    const endpoint = url.replace("/strategy-demo/berto-execution", "/strategy-demo/berto-mt4-connection");
    const cached = await fetch(endpoint);
    assert.equal(cached.status, 200);
    assert.equal(cached.headers.get("cache-control"), "private, no-store");
    assert.equal(GetBertoMt4ConnectionResponse.parse(await cached.json()).reason, "BRIDGE_UNAVAILABLE");

    const fresh = await fetch(`${endpoint}/check`, { method: "POST" });
    assert.equal(fresh.status, 200);
    assert.equal(GetBertoMt4ConnectionResponse.parse(await fresh.json()).status, "UNAVAILABLE");
    assert.equal(cachedReads, 1);
    assert.equal(freshReads, 1);
  });

  let forbiddenReads = 0;
  await withApi({
    resolveUser: () => "owner",
    entitled: async () => false,
    mt4Report: async () => { forbiddenReads++; return report; },
    checkMt4Report: async () => { forbiddenReads++; return report; },
  }, async url => {
    const endpoint = url.replace("/strategy-demo/berto-execution", "/strategy-demo/berto-mt4-connection");
    assert.equal((await fetch(endpoint)).status, 403);
    assert.equal((await fetch(`${endpoint}/check`, { method: "POST" })).status, 403);
  });
  assert.equal(forbiddenReads, 0);
});

test("owner identity is server-derived and unknown actions cannot enable execution", async () => {
  const seen: string[] = [];
  await withApi({ resolveUser: () => "authenticated-owner", entitled: async () => true,
    start: async id => { seen.push(id); }, report: async id => { seen.push(id); return report; } }, async url => {
    assert.equal((await fetch(url, post({ action: "LIVE" }))).status, 400);
    const response = await fetch(url, post({ action: "start", userId: "victim", accountId: "victim" }));
    assert.equal(response.status, 200);
    const body = GetBertoDemoExecutionResponse.parse(await response.json());
    assert.equal(body.liveEnabled, false);
    assert.equal(body.netProfit, null);
  });
  assert.deepEqual(seen, ["authenticated-owner", "authenticated-owner"]);
});

test("revoking entitlement cannot prevent the owner from requesting protective stop", async () => {
  let stopped = "";
  await withApi({ resolveUser: () => "owner", entitled: async () => false,
    stop: async id => { stopped = id; }, report: async () => ({ ...report, phase: "PAUSING" }) }, async url => {
    const response = await fetch(url, post({ action: "stop" }));
    assert.equal(response.status, 200);
    assert.equal(GetBertoDemoExecutionResponse.parse(await response.json()).phase, "PAUSING");
  });
  assert.equal(stopped, "owner");
});

test("bridge refusal is explicit and incomplete report evidence is never fabricated", async () => {
  await withApi({ resolveUser: () => "owner", entitled: async () => true,
    start: async () => { throw new Error("DEMO bridge not ready"); },
    report: async () => { throw new Error("DB unavailable"); } }, async url => {
    const response = await fetch(url, post({ action: "start" }));
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "DEMO bridge not ready" });
    assert.equal((await fetch(url)).status, 503);
  });
});
