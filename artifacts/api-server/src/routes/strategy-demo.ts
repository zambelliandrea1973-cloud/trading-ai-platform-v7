import { getAuth } from "@clerk/express";
import { Router, type IRouter, type Request, type Response } from "express";
import { mt5BridgeAdapter } from "../lib/broker/mt5-bridge-adapter";
import {
  buildStrategyDemoStatus,
  DEMO_STRATEGIES,
  evaluateBertoDemo,
  evaluateFiveBrainsDemo,
  waitForStrategy,
} from "../lib/strategyDemo";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";

type M1Reader = {
  getM1Candles?: (request: {
    accountId: string;
    symbol: string;
    from: string;
    to: string;
    limit: number;
  }) => Promise<Awaited<ReturnType<typeof mt5BridgeAdapter.getM1Candles>>>;
  getStatus: () => Promise<{ connected: boolean }>;
};

interface StrategyDemoRouterDependencies {
  adapter?: M1Reader;
  entitlementCheck?: typeof hasStrategyEntitlement;
  resolveUserId?: (request: Request) => string | undefined;
}

function clerkUserId(req: Request): string | undefined {
  try {
    const auth = getAuth(req);
    const claimUserId = auth?.sessionClaims?.userId;
    return typeof claimUserId === "string" ? claimUserId : auth?.userId ?? undefined;
  } catch {
    return undefined;
  }
}

export function createStrategyDemoRouter(
  dependencies: StrategyDemoRouterDependencies = {},
): IRouter {
  const router: IRouter = Router();
  const adapter = dependencies.adapter ?? mt5BridgeAdapter;
  const entitlementCheck = dependencies.entitlementCheck ?? hasStrategyEntitlement;
  const resolveUserId = dependencies.resolveUserId ?? clerkUserId;

  router.get("/strategy-demo/status", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    let entitlements: Record<string, boolean>;
    try {
      const grants = await Promise.all([
        entitlementCheck(userId, DEMO_STRATEGIES.berto),
        entitlementCheck(userId, DEMO_STRATEGIES.fiveBrains),
      ]);
      entitlements = {
        [DEMO_STRATEGIES.berto]: grants[0] === true,
        [DEMO_STRATEGIES.fiveBrains]: grants[1] === true,
      };
    } catch {
      res.status(503).json({ error: "Strategy entitlement service unavailable; DEMO access denied." });
      return;
    }
    let connected = false;
    try {
      connected = (await adapter.getStatus()).connected === true;
    } catch {
      connected = false;
    }
    res.json(buildStrategyDemoStatus(connected, entitlements));
  });

  router.post("/strategy-demo/berto/evaluate", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!(await requireEntitlement(userId, DEMO_STRATEGIES.berto, entitlementCheck, res))) return;

    const { accountId, symbol, from, to, limit } = req.body ?? {};
    if (
      typeof accountId !== "string" || !accountId.trim()
      || typeof symbol !== "string" || !symbol.trim()
      || typeof from !== "string" || typeof to !== "string"
      || !Number.isInteger(limit) || limit < 1 || limit > 1500
    ) {
      res.json(waitForStrategy(DEMO_STRATEGIES.berto, "Explicit accountId, symbol, UTC from/to, and a valid M1 limit are required."));
      return;
    }
    if (typeof adapter.getM1Candles !== "function") {
      res.json(waitForStrategy(DEMO_STRATEGIES.berto, "Native MT5 historical M1 endpoint is unavailable."));
      return;
    }
    try {
      const candles = await adapter.getM1Candles({
        accountId,
        symbol,
        from,
        to,
        limit,
      });
      res.json(evaluateBertoDemo(req.body, candles));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Native historical M1 is unavailable.";
      res.json(waitForStrategy(
        DEMO_STRATEGIES.berto,
        message.toLowerCase().includes("m1") || message.toLowerCase().includes("rates")
          ? `Native historical M1 unavailable: ${message}`
          : `Historical M1 could not be validated: ${message}`,
      ));
    }
  });

  router.post("/strategy-demo/five-brains/evaluate", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!(await requireEntitlement(userId, DEMO_STRATEGIES.fiveBrains, entitlementCheck, res))) return;
    res.json(evaluateFiveBrainsDemo(req.body));
  });

  return router;
}

async function requireEntitlement(
  userId: string,
  strategyId: string,
  entitlementCheck: typeof hasStrategyEntitlement,
  res: Response,
): Promise<boolean> {
  try {
    if (await entitlementCheck(userId, strategyId)) return true;
    res.status(403).json({ error: "Strategy DEMO entitlement required." });
    return false;
  } catch {
    res.status(503).json({ error: "Strategy entitlement service unavailable; DEMO access denied." });
    return false;
  }
}

export default createStrategyDemoRouter();