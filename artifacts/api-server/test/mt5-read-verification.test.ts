import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import express from "express";
import type { AddressInfo } from "node:net";
import { createMt5ReadVerificationRouter } from "../src/routes/mt5-read-verification";
import { verifyNativeReads, type ReadVerificationAdapter, type ReadVerificationStore } from "../src/lib/broker/read-verification";
import type { OutboundDeviceRecord } from "../src/lib/broker/outbound-store";
import type { Mt5ReadVerificationReport } from "@workspace/api-zod";
import { PostgresReadVerificationStore } from "../src/lib/broker/read-verification";
import { db, mt5OutboundDevicesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

const selected = "paired-device";
const time = new Date("2026-10-06T09:15:00.000Z");
function adapter(overrides: Partial<ReadVerificationAdapter> = {}): ReadVerificationAdapter {
  return {
    getStatus: async () => ({ connected: true } as Awaited<ReturnType<ReadVerificationAdapter["getStatus"]>>),
    getAccountSnapshot: async () => ({
      externalAccountId: "private-account", balance: 1000, equity: 1000, currency: "USD",
      accountEnvironment: "DEMO", terminalType: "MT5", accountIdentityVerified: true,
    }),
    getNativeCandles: async (request) => {
      assert.deepEqual(request, {
        accountId: "private-account", symbol: "US500", timeframe: "M1", count: 20,
      });
      return [{ timestamp: "2026-10-06T09:14:00.000Z", close: 5700 } as Awaited<ReturnType<ReadVerificationAdapter["getNativeCandles"]>>[number]];
    },
    recordDataReadSuccess: async () => {},
    recordDataReadFailure: async () => {},
    ...overrides,
  };
}

test("verifies account and bounded native reads without exposing identity or balances", async () => {
  const result = await verifyNativeReads(selected, adapter(), () => time);
  assert.equal(result.reason, "verified");
  assert.equal(result.accountVerified, true);
  assert.equal(result.candlesVerified, true);
  assert.equal(result.candleCount, 1);
  assert.equal(result.latestClose, 5700);
  assert.equal(result.readOnly, true);
  assert.equal(result.liveEnabled, false);
  assert.equal(result.clockAligned, true);
  assert.equal(result.latestCandleAxiAt, "2026-10-06T12:14:00.000+03:00");
  assert.equal(result.latestCandleRomeAt, "2026-10-06T11:14:00.000+02:00");
  assert.equal(JSON.stringify(result).includes("private-account"), false);
  assert.equal(JSON.stringify(result).includes("balance"), false);
});

test("offline health prevents all account and candle reads", async () => {
  const result = await verifyNativeReads(selected, adapter({
    getStatus: async () => ({ connected: false } as Awaited<ReturnType<ReadVerificationAdapter["getStatus"]>>),
    getAccountSnapshot: async () => { assert.fail("offline account read"); },
    getNativeCandles: async () => { assert.fail("offline candle read"); },
  }));
  assert.equal(result.reason, "health_unavailable");
  assert.equal(result.accountVerified, false);
});

test("current quotes have independent source clocks and missing ticks do not upgrade historical proof", async () => {
  const source = adapter({
    getVerifiedQuote: async () => ({
      accountId: "private-account", symbol: "US500", brokerSymbol: "SP500",
      terminalType: "MT5", accountEnvironment: "DEMO", bid: 5700, ask: 5701,
      timestamp: time.toISOString(),
      provenance: { source: "mt5-terminal", dataType: "executable-quote", retrievedAt: time.toISOString() },
    }),
  });
  const result = await verifyNativeReads(selected, source, () => time);
  assert.equal(result.quoteAt, time.toISOString());
  assert.equal(result.quoteSource, "mt5-terminal");
  assert.equal(JSON.stringify(result).includes("private-account"), false);
  const missing = await verifyNativeReads(selected, adapter({
    getVerifiedQuote: async () => { throw new Error("private quote unavailable"); },
  }), () => time);
  assert.equal(missing.quoteAt, undefined);
  assert.equal(missing.candlesVerified, true);
});

test("LIVE, unknown, unverified and MT4 accounts cannot proceed to candles", async () => {
  for (const invalid of [
    { accountEnvironment: "REAL" as const },
    { accountEnvironment: undefined },
    { accountIdentityVerified: false },
    { terminalType: "MT4" as const },
    { externalAccountId: undefined },
  ]) {
    const base = await adapter().getAccountSnapshot();
    const result = await verifyNativeReads(selected, adapter({
      getAccountSnapshot: async () => ({ ...base, ...invalid }),
      getNativeCandles: async () => { assert.fail("unsafe account dispatched candle request"); },
    }));
    assert.equal(result.reason, "account_not_demo");
    assert.equal(result.candlesVerified, false);
  }
});

test("empty and malformed/unavailable candles never claim successful verification", async () => {
  for (const read of [
    async () => [],
    async () => { throw new Error("private-account invalid native data"); },
  ]) {
    const result = await verifyNativeReads(selected, adapter({ getNativeCandles: read }));
    assert.equal(result.accountVerified, true);
    assert.equal(result.candlesVerified, false);
    assert.equal(result.candleCount, 0);
    assert.equal(JSON.stringify(result).includes("private-account"), false);
  }
});

test("account failures are sanitized and stop candle dispatch", async () => {
  const result = await verifyNativeReads(selected, adapter({
    getAccountSnapshot: async () => { throw new Error("private-account"); },
    getNativeCandles: async () => { assert.fail("account failure dispatched candles"); },
  }));
  assert.equal(result.reason, "account_unavailable");
  assert.equal(JSON.stringify(result).includes("private-account"), false);
});

class Reports implements ReadVerificationStore {
  report: Mt5ReadVerificationReport | null = null;
  busy = false;
  saved = true;
  async load() { return this.report; }
  async claim() { if (this.busy) return false; this.busy = true; return true; }
  async save(_device: string, _attempt: string, report: Mt5ReadVerificationReport) {
    if (!this.saved) return false;
    this.report = report; return true;
  }
  async release() { this.busy = false; }
}

test("HTTP owner gate, selector rejection, persistence, serialization, busy and save-failure paths", async () => {
  let owner = "owner";
  let revoked = false;
  let configured = true;
  let reads = 0;
  const reports = new Reports();
  const env: Record<string, string | undefined> = {
    MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: selected,
  };
  const app = express().use(express.json()).use(createMt5ReadVerificationRouter({
    env, userId: () => owner || undefined, reports,
    devices: {
      getDevice: async () => configured ? ({
        deviceId: selected, clerkUserId: "owner", status: revoked ? "revoked" : "paired",
      } as OutboundDeviceRecord) : undefined,
    },
    adapter: adapter({
      getAccountSnapshot: async () => { reads++; return adapter().getAccountSnapshot(); },
    }),
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/broker/mt5/outbound/read-verification`;
  try {
    owner = "";
    assert.equal((await fetch(url)).status, 401);
    owner = "other-owner";
    assert.equal((await fetch(url, { method: "POST" })).status, 403);
    assert.equal((await fetch(url)).status, 403);
    owner = "owner"; revoked = true;
    assert.equal((await fetch(url, { method: "POST" })).status, 403);
    revoked = false; configured = false;
    assert.equal((await fetch(url)).status, 403);
    configured = true; env.MT5_BRIDGE_TRANSPORT = "inbound";
    assert.equal((await fetch(url)).status, 409);
    env.MT5_BRIDGE_TRANSPORT = "outbound";
    const rejected = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "caller-account", symbol: "EURUSD" }),
    });
    assert.equal(rejected.status, 400);
    assert.equal(reads, 0);
    assert.deepEqual(await (await fetch(url)).json(), { report: null });
    const success = await fetch(url, { method: "POST" });
    assert.equal(success.status, 200);
    assert.equal(success.headers.get("cache-control"), "private, no-store");
    const result = await success.json() as { report: { reason: string; checkedAt: string;
      clockAligned: boolean; latestCandleAxiAt: string; latestCandleRomeAt: string } };
    assert.equal(result.report.reason, "verified");
    assert.equal(result.report.clockAligned, true);
    assert.equal(result.report.latestCandleAxiAt, "2026-10-06T12:14:00.000+03:00");
    assert.equal(result.report.latestCandleRomeAt, "2026-10-06T11:14:00.000+02:00");
    assert.equal(typeof result.report.checkedAt, "string");
    assert.deepEqual(await (await fetch(url)).json(), result);
    reports.busy = true;
    assert.equal((await fetch(url, { method: "POST" })).status, 429);
    assert.equal(reads, 1);
    reports.busy = false; reports.saved = false;
    assert.equal((await fetch(url, { method: "POST" })).status, 503);
    assert.equal(reports.busy, false);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});

test("PostgreSQL lease and report survive store instances; expired workers cannot overwrite newer checks",
  { skip: process.env.READ_VERIFICATION_POSTGRES_TEST !== "true" }, async () => {
    const deviceId = `verification-test-${randomUUID()}`;
    await db.insert(mt5OutboundDevicesTable).values({
      id: deviceId, clerkUserId: "verification-test-owner", tokenHash: "unused-test-hash",
    });
    try {
      const first = new PostgresReadVerificationStore();
      const second = new PostgresReadVerificationStore();
      const start = new Date();
      assert.equal(await first.load(deviceId), null);
      const claims = await Promise.all([first.claim(deviceId, start, "first"), second.claim(deviceId, start, "second")]);
      assert.equal(claims.filter(Boolean).length, 1);
      const replacement = new Date(start.getTime() + 121_000);
      assert.equal(await second.claim(deviceId, replacement, "replacement"), true);
      const report = await verifyNativeReads(deviceId, adapter(), () => time);
      assert.equal(await first.save(deviceId, "first", report), false);
      await first.release(deviceId, "first");
      assert.equal(await second.save(deviceId, "replacement", report), true);
      assert.deepEqual(await new PostgresReadVerificationStore().load(deviceId), report);
      assert.equal(await first.claim(deviceId, new Date(replacement.getTime() + 1), "new"), true);
      await second.release(deviceId, "replacement");
      assert.equal(await second.claim(deviceId, new Date(replacement.getTime() + 1), "same-timestamp"), false);
      await first.release(deviceId, "new");
      assert.equal(await first.claim(deviceId, replacement, "old-format"), true);
      assert.equal(await first.save(deviceId, "old-format", {
        ...report, clockAligned: undefined, latestCandleAxiAt: undefined, latestCandleRomeAt: undefined,
      }), true);
      const historical = await second.load(deviceId);
      assert.equal(historical?.reason, "clock_unverified");
      assert.equal(historical?.accountVerified, true);
      assert.equal(historical?.candlesVerified, false);
      assert.equal(historical?.latestCandleAt, null);
    } finally {
      await db.delete(mt5OutboundDevicesTable).where(eq(mt5OutboundDevicesTable.id, deviceId));
    }
  });
