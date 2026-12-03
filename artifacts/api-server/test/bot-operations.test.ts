import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { once } from "node:events";
import { BOT_DEFINITIONS, assignedPaperTerminal, paperSourcePolicy } from "../src/lib/bot-registry";
import { projectBotChannel } from "../src/lib/bot-operational-state";
import { transitionPaperSource } from "../src/lib/paper-source-transition";
import { initialPaperBook, PAPER_IDS } from "../src/lib/berto-paper-engine";
import { controlBotOperation, operationHandlers } from "../src/lib/bot-operations";
import { createBotOperationsRouter } from "../src/routes/bot-operations";
import { ControlBotOperationResponse, GetBotOperationsResponse } from "@workspace/api-zod";
import { BERTO_PROFILES } from "../src/lib/berto-profiles";

const berto10 = BOT_DEFINITIONS.find(b => b.id === "BERTO_10")!;
const now = Date.parse("2026-12-03T12:00:00Z");
test("one registry defines the terminal for both channels; no invented BERTO9", () => {
  assert.equal(new Set(BOT_DEFINITIONS.map(b => b.id)).size, BOT_DEFINITIONS.length);
  assert.equal(new Set(BOT_DEFINITIONS.map(b => b.paperStrategyId)).size, BOT_DEFINITIONS.length);
  assert.equal(assignedPaperTerminal("BERTO_VARIANT_10"), "MT4");
  assert.equal(assignedPaperTerminal("BERTO_VARIANT_11"), "MT4");
  assert.equal(assignedPaperTerminal("ANDREA10_PAPER"), "MT5");
  assert.equal(BOT_DEFINITIONS.some(b => String(b.id) === "BERTO_9"), false);
  assert.deepEqual(PAPER_IDS, BOT_DEFINITIONS.filter(b => b.family === "BERTO").map(b => b.paperStrategyId));
  assert.deepEqual(
    BOT_DEFINITIONS.filter(b => b.family === "BERTO" && b.nativeIntegration === "ENGINE").map(b => b.nativeStrategyId).sort(),
    Object.keys(BERTO_PROFILES).sort(),
  );
  const response = GetBotOperationsResponse.parse({
    checkedAt: new Date(now).toISOString(), liveEnabled: false,
    bots: BOT_DEFINITIONS.map(bot => ({ ...bot, channels: [
      projectBotChannel(bot, "DEMO", undefined, now), projectBotChannel(bot, "PAPER", undefined, now),
    ] })),
  });
  assert.equal(response.bots.length, BOT_DEFINITIONS.length);
  assert.equal(response.bots.find(b => b.id === "BERTO_11")?.channels[0].pauseBehavior, "NONE");
  assert.throws(() => assignedPaperTerminal("unknown"), /non registrato/);
});
test("legacy exposure stays on MT5 with new entries prohibited, not silently rerouted", () => {
  assert.deepEqual(paperSourcePolicy("BERTO_VARIANT_10", "old-mt5", [{}]), {
    expected: "MT4", actual: "MT5", aligned: false, manageLegacyExposure: true, allowEntries: false,
  });
  assert.equal(paperSourcePolicy("BERTO_VARIANT_10", "MT4_READONLY_BRIDGE:owned", []).allowEntries, true);
});
const transitionInput = () => ({
  strategyId: "BERTO_VARIANT_10", deviceId: "old-mt5", accountId: "old-demo", currency: "EUR",
  targetCurrency: "EUR", enabled: false, action: "start", at: new Date(now).toISOString(),
  book: { ...initialPaperBook(10_240), peak: 10_500, maxDrawdown: 2,
    lastBar: "old-bar", berto10: { levelsFromOldFeed: true } },
});
test("explicit flat cutover preserves cash, drawdown and archived source state without changing the old book", () => {
  const input = transitionInput(), before = structuredClone(input);
  const changed = transitionPaperSource(input);
  assert.deepEqual(input, before);
  assert.equal(changed.cash, 10_240);
  assert.equal(changed.equity, 10_240);
  assert.equal(changed.peak, 10_500);
  assert.equal(changed.maxDrawdown, 2);
  assert.equal(changed.lastBar, input.book.lastBar);
  assert.deepEqual(changed.berto10, input.book.berto10);
  assert.notEqual(changed.berto10, input.book.berto10);
  assert.equal(changed.sourceTransitions?.[0].fromTerminal, "MT5");
  assert.deepEqual(changed.sourceTransitions?.[0].previousBook.berto10, input.book.berto10);
  assert.notEqual(changed.sourceTransitions?.[0].previousAccountFingerprint, input.accountId);
});
test("cutover refuses enabled bots, pending/open positions, pending close, configuration, currency conversion and other bots", () => {
  const input = transitionInput();
  for (const overrides of [
    { enabled: true }, { action: "configure" }, { targetCurrency: "USD" }, { strategyId: "BERTO_VARIANT_11" },
    { book: { ...input.book, manualCloseRequestedAt: new Date(now).toISOString() } },
    { book: { ...input.book, positions: [{ status: "OPEN" }] } },
    { book: { ...input.book, positions: [{ status: "PENDING" }] } },
  ]) assert.throws(() => transitionPaperSource({ ...input, ...overrides } as Parameters<typeof transitionPaperSource>[0]));
});
test("normalized status separates authorization, waiting, freshness and source mismatch", () => {
  const bot = BOT_DEFINITIONS[0];
  const base = { enabled: true, state: { dataHealth: { lastVerifiedAt: new Date(now).toISOString() } },
    phase: "MONITORING", deviceId: "owner-pc", lastCycleAt: new Date(now) };
  assert.equal(projectBotChannel(bot, "PAPER", base, now).phase, "ACTIVE");
  assert.equal(projectBotChannel(bot, "PAPER", base, now + 11_000).phase, "UNVERIFIED");
  assert.equal(projectBotChannel(bot, "PAPER", { ...base, phase: "WAIT_SESSION" }, now).phase, "WAITING");
  assert.equal(projectBotChannel(bot, "PAPER", { ...base, lastCycleAt: new Date(now - 100_000) }, now).phase, "UNVERIFIED");
  assert.equal(projectBotChannel(bot, "PAPER", { ...base, enabled: false, phase: "PAUSED" }, now).phase, "PAUSED");
  assert.equal(projectBotChannel(bot, "DEMO", { ...base, enabled: false, phase: "PAUSING" }, now).phase, "WAITING");
  assert.equal(projectBotChannel(bot, "DEMO", base, now).pauseBehavior, "CLOSE_EXPOSURE");
  assert.equal(projectBotChannel(bot, "PAPER", base, now).pauseBehavior, "MANAGE_EXPOSURE");
  const andrea = BOT_DEFINITIONS.find(b => b.id === "ANDREA10")!;
  const andreaRow = { mode: "SIMULATION", state: { phase: "POSITION_OPEN",
    marketObservedAt: new Date(now).toISOString() }, deviceId: "owner-pc", lastCycleAt: new Date(now) };
  assert.equal(projectBotChannel(andrea, "PAPER", andreaRow, now).phase, "ACTIVE");
  assert.equal(projectBotChannel(andrea, "PAPER", andreaRow, now + 11_000).phase, "UNVERIFIED");
  assert.equal(projectBotChannel(andrea, "PAPER", { ...andreaRow, state: {
    ...andreaRow.state, phase: "RECONCILING" } }, now).phase, "WAITING");
  const mismatch = projectBotChannel(berto10, "PAPER", base, now);
  assert.equal(mismatch.phase, "UNVERIFIED");
  assert.equal(mismatch.sourceStatus, "MIGRATION_REQUIRED");
  assert.deepEqual(projectBotChannel(berto10, "DEMO").actions, ["verify"]);
  assert.equal(projectBotChannel(berto10, "DEMO").enabled, null);
});
test("dispatcher isolates DEMO/PAPER, routes every registered bot and refuses unsupported actions or implicit master changes", async () => {
  const calls: unknown[][] = [];
  const capture = (name: string) => async (...args: unknown[]) => { calls.push([name, ...args]); return {} as never; };
  const handlers = { ...operationHandlers, simulation: capture("simulation"), andrea9: capture("andrea9"),
    andrea10: capture("andrea10"), andrea10Paper: capture("andrea10Paper"),
    startDemo: capture("startDemo"), pauseDemo: capture("pauseDemo"), verifyMt4: capture("verifyMt4") };
  for (const bot of BOT_DEFINITIONS) {
    calls.length = 0;
    const receipt = await controlBotOperation("owner", bot.id, "PAPER", { action: "start" }, handlers);
    assert.equal(ControlBotOperationResponse.parse(receipt).channel, "PAPER");
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], "owner");
    assert.ok(!["startDemo", "andrea10"].includes(calls[0][0] as string));
  }
  calls.length = 0;
  await assert.rejects(() => controlBotOperation("owner", "BERTO_1", "DEMO", { action: "start" }, handlers));
  await assert.rejects(() => controlBotOperation("owner", "BERTO_10", "DEMO", { action: "start", confirmDemo: true }, handlers));
  await assert.rejects(() => controlBotOperation("owner", "BERTO_4", "DEMO", { action: "pause" }, handlers));
  await assert.rejects(() => controlBotOperation("owner", "ANDREA10", "PAPER", { action: "close" }, handlers));
  await assert.rejects(() => controlBotOperation("owner", "BERTO_1", "PAPER", { action: "start", deviceId: "foreign" }, handlers));
  assert.equal(calls.length, 0);
  await controlBotOperation("owner", "ANDREA10", "DEMO", { action: "start", confirmDemo: true }, handlers);
  assert.deepEqual(calls.pop(), ["andrea10", "owner", { mode: "DEMO", confirmDemo: true }]);
  await controlBotOperation("owner", "BERTO_3", "DEMO", { action: "pause" }, handlers);
  assert.deepEqual(calls.pop(), ["pauseDemo", "owner", "BERTO_DAX_0910_DEMO"]);
  await controlBotOperation("owner", "BERTO_11", "DEMO", { action: "verify" }, handlers);
  assert.deepEqual(calls.pop(), ["verifyMt4", "owner", "BERTO_VARIANT_11_MT4"]);
});
test("HTTP contract authenticates, rejects unknown inputs and preserves protective commands after revocation", async () => {
  let identity: string | null = "owner", writes = 0;
  const app = express();
  app.use(express.json(), createBotOperationsRouter({
    owner: () => identity, entitled: async () => false,
    read: async () => ({ checkedAt: new Date(now).toISOString(), liveEnabled: false, bots: [] }),
    control: async (_user, botId, channel, input) => { writes++; return { botId, channel, action: input.action, accepted: true }; },
  }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body: unknown) => fetch(base + path, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.equal(GetBotOperationsResponse.parse(await (await fetch(base + "/bot-operations")).json()).liveEnabled, false);
    assert.equal((await post("/bot-operations/BERTO_1/PAPER", { action: "start" })).status, 403);
    assert.equal((await post("/bot-operations/BERTO_1/PAPER", { action: "pause" })).status, 200);
    assert.equal((await post("/bot-operations/BERTO_1/PAPER", { action: "close" })).status, 200);
    assert.equal((await post("/bot-operations/BERTO_1/LIVE", { action: "start" })).status, 400);
    assert.equal((await post("/bot-operations/unknown/PAPER", { action: "pause" })).status, 400);
    assert.equal((await post("/bot-operations/BERTO_1/PAPER", { action: "pause", userId: "other" })).status, 400);
    identity = null;
    assert.equal((await fetch(base + "/bot-operations")).status, 401);
    assert.equal((await post("/bot-operations/BERTO_1/PAPER", { action: "pause" })).status, 401);
    assert.equal(writes, 2);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
