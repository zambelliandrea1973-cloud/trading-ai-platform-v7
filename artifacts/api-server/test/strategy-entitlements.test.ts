import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import express from "express";
import { createDecisionRouter } from "../src/routes/decision";
import { createStrategyComparisonRouter } from "../src/routes/strategy-comparison";
import {
  demoEntitlementEnabled,
  isStrategyEntitlementAdmin,
  isStrategyEntitlementId,
  STRATEGY_ENTITLEMENT_REGISTRY,
} from "../src/lib/strategyEntitlements";

test("registry contains the supported DEMO strategies and never enables LIVE", () => {
  assert.deepEqual(Object.keys(STRATEGY_ENTITLEMENT_REGISTRY).sort(), [
    "BERTO_GOLDEN_SETUP",
    "FIVE_BRAINS_STRATEGY",
  ]);
  for (const entry of Object.values(STRATEGY_ENTITLEMENT_REGISTRY)) {
    assert.equal(entry.demoEntitlement, true);
    assert.equal(entry.liveEnabled, false);
  }
  assert.equal(isStrategyEntitlementId("UNREGISTERED_STRATEGY"), false);
});

test("administrator identity is server-allowlisted and denies by default", () => {
  assert.equal(isStrategyEntitlementAdmin("user_1", undefined), false);
  assert.equal(isStrategyEntitlementAdmin("user_1", ""), false);
  assert.equal(isStrategyEntitlementAdmin(undefined, "user_1"), false);
  assert.equal(isStrategyEntitlementAdmin("user_1", "user_2,user_1"), true);
  assert.equal(isStrategyEntitlementAdmin("user_10", "user_1"), false);
});

test("missing or disabled entitlement rows are denied by default", () => {
  assert.equal(demoEntitlementEnabled(undefined), false);
  assert.equal(demoEntitlementEnabled({ enabled: false }), false);
  assert.equal(demoEntitlementEnabled({ enabled: true }), true);
});

async function withRouter<T>(
  router: express.Router,
  callback: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = await new Promise<Server>((resolve, reject) => {
    const instance = createServer(app);
    instance.once("error", reject);
    instance.listen(0, "127.0.0.1", () => resolve(instance));
  });
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    return await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("strategy comparison returns only granted strategy data and reports separate access flags", async () => {
  const checked: Array<[string | undefined, string]> = [];
  const router = createStrategyComparisonRouter({
    resolveUserId: () => "user-1",
    entitlementCheck: async (userId, strategyId) => {
      checked.push([userId, strategyId]);
      return strategyId === "FIVE_BRAINS_STRATEGY";
    },
    comparisonStore: {
      list: async () => [
        {
          strategy: "FIVE_BRAINS_STRATEGY",
          openedAt: "2025-01-01T00:00:00.000Z",
          closedAt: "2025-01-01T01:00:00.000Z",
          initialCapital: 5_000,
          netPnl: 100,
          riskAmount: 50,
          fees: 1,
          slippage: 1,
        },
        {
          strategy: "BERTO_GOLDEN_SETUP",
          openedAt: "2025-01-02T00:00:00.000Z",
          closedAt: "2025-01-02T01:00:00.000Z",
          initialCapital: 5_000,
          netPnl: 900,
          riskAmount: 50,
          fees: 1,
          slippage: 1,
        },
      ],
    },
  });
  await withRouter(router, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-comparison`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      strategies: Record<string, { netPnl: number }>;
      access: Record<string, boolean>;
      bertoRules?: unknown;
      measurementAudit?: unknown;
    };
    assert.deepEqual(Object.keys(body.strategies), ["FIVE_BRAINS_STRATEGY"]);
    assert.equal(body.strategies.FIVE_BRAINS_STRATEGY?.netPnl, 100);
    assert.equal(body.access.FIVE_BRAINS_STRATEGY, true);
    assert.equal(body.access.BERTO_GOLDEN_SETUP, false);
    assert.equal("bertoRules" in body, false);
    assert.equal("measurementAudit" in body, false);
  });
  assert.deepEqual(checked.sort((a, b) => a[1].localeCompare(b[1])), [
    ["user-1", "BERTO_GOLDEN_SETUP"],
    ["user-1", "FIVE_BRAINS_STRATEGY"],
  ]);
});

test("Berto measurement audit is positively scoped and never includes a denied strategy", async () => {
  let auditReads = 0;
  const initialCapital = Number(process.env["STRATEGY_LAB_INITIAL_CAPITAL"]) || 5_000;
  const router = createStrategyComparisonRouter({
    resolveUserId: () => "user-berto",
    entitlementCheck: async (_userId, strategyId) => strategyId === "BERTO_GOLDEN_SETUP",
    comparisonStore: {
      list: async () => [{
        strategy: "BERTO_GOLDEN_SETUP",
        openedAt: "2025-01-01T00:00:00.000Z",
        closedAt: "2025-01-01T01:00:00.000Z",
        initialCapital,
        netPnl: 17,
        riskAmount: 20,
        fees: 1,
        slippage: 0.25,
      }, {
        strategy: "FIVE_BRAINS_STRATEGY",
        openedAt: "2025-01-02T00:00:00.000Z",
        closedAt: "2025-01-02T01:00:00.000Z",
        initialCapital,
        netPnl: 9_999,
        riskAmount: 20,
        fees: 1,
        slippage: 0,
      }],
      listWithAudit: async () => {
        auditReads += 1;
        return {
          trades: [{
            strategy: "BERTO_GOLDEN_SETUP",
            openedAt: "2025-01-01T00:00:00.000Z",
            closedAt: "2025-01-01T01:00:00.000Z",
            initialCapital,
            netPnl: 17,
            riskAmount: 20,
            fees: 1,
            slippage: 0.25,
          }, {
            strategy: "FIVE_BRAINS_STRATEGY",
            openedAt: "2025-01-02T00:00:00.000Z",
            closedAt: "2025-01-02T01:00:00.000Z",
            initialCapital,
            netPnl: 9_999,
            riskAmount: 20,
            fees: 1,
            slippage: 0,
          }],
          audit: {
            includedComparisonRows: 0,
            includedDemoRows: 1,
            excluded: [
              {
                strategy: "BERTO_GOLDEN_SETUP",
                externalTradeId: "legacy-berto-trade",
                source: "comparison",
                reason: "LEGACY_BERTO_ROW_MISSING_VERIFIED_CLOSE_MEASUREMENT",
              },
              {
                strategy: "FIVE_BRAINS_STRATEGY",
                externalTradeId: "must-not-leak",
                source: "comparison",
                reason: "PRIVATE_OTHER_STRATEGY_EXCLUSION",
              },
            ],
          },
        };
      },
    },
  });

  await withRouter(router, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-comparison`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      strategies: Record<string, { netPnl: number }>;
      access: Record<string, boolean>;
      measurementAudit?: {
        strategyId: string;
        includedVerifiedBertoRows: number;
        excludedBertoRows: Array<{
          strategyId: string;
          externalTradeId: string;
          source: string;
          reason: string;
        }>;
      };
    };
    assert.deepEqual(Object.keys(body.strategies), ["BERTO_GOLDEN_SETUP"]);
    assert.equal(body.strategies.BERTO_GOLDEN_SETUP?.netPnl, 17);
    assert.equal(body.access.BERTO_GOLDEN_SETUP, true);
    assert.equal(body.access.FIVE_BRAINS_STRATEGY, false);
    assert.equal(body.measurementAudit?.strategyId, "BERTO_GOLDEN_SETUP");
    assert.equal(body.measurementAudit?.includedVerifiedBertoRows, 1);
    assert.deepEqual(body.measurementAudit?.excludedBertoRows, [{
      strategyId: "BERTO_GOLDEN_SETUP",
      externalTradeId: "legacy-berto-trade",
      source: "comparison",
      reason: "LEGACY_BERTO_ROW_MISSING_VERIFIED_CLOSE_MEASUREMENT",
    }]);
    assert.equal(JSON.stringify(body.measurementAudit).includes("FIVE_BRAINS_STRATEGY"), false);
    assert.equal(JSON.stringify(body.measurementAudit).includes("must-not-leak"), false);
  });
  assert.equal(auditReads, 1);
});

test("strategy routes return 401, 403 and fail-closed 503 for entitlement failures", async () => {
  const noIdentity = createStrategyComparisonRouter({
    resolveUserId: () => undefined,
    entitlementCheck: async () => true,
  });
  await withRouter(noIdentity, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-comparison`);
    assert.equal(response.status, 401);
  });

  const deniedComparison = createStrategyComparisonRouter({
    resolveUserId: () => "user-1",
    entitlementCheck: async () => false,
    comparisonStore: { list: async () => { assert.fail("store must not be read"); } },
  });
  await withRouter(deniedComparison, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-comparison`);
    assert.equal(response.status, 403);
  });

  const outageComparison = createStrategyComparisonRouter({
    resolveUserId: () => "user-1",
    entitlementCheck: async () => { throw new Error("database unavailable"); },
  });
  await withRouter(outageComparison, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-comparison`);
    assert.equal(response.status, 503);
  });

  const deniedPlan = createStrategyComparisonRouter({
    resolveUserId: () => "user-1",
    entitlementCheck: async () => false,
  });
  await withRouter(deniedPlan, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-comparison/berto/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 403);
  });

  const unauthenticatedPlan = createStrategyComparisonRouter({
    resolveUserId: () => undefined,
    entitlementCheck: async () => true,
  });
  await withRouter(unauthenticatedPlan, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/strategy-comparison/berto/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 401);
  });

  for (const path of ["/decision/evaluate", "/statistical/evaluate"]) {
    const unauthenticated = createDecisionRouter({
      resolveUserId: () => undefined,
      entitlementCheck: async () => true,
    });
    await withRouter(unauthenticated, async (baseUrl) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(response.status, 401);
    });

    const denied = createDecisionRouter({
      resolveUserId: () => "user-1",
      entitlementCheck: async (_userId, strategyId) => {
        assert.equal(strategyId, "FIVE_BRAINS_STRATEGY");
        return false;
      },
    });
    await withRouter(denied, async (baseUrl) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(response.status, 403);
    });

    const outage = createDecisionRouter({
      resolveUserId: () => "user-1",
      entitlementCheck: async () => { throw new Error("database unavailable"); },
    });
    await withRouter(outage, async (baseUrl) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(response.status, 503);
    });
  }
});