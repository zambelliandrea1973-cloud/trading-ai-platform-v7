import { getAuth } from "@clerk/express";
import { Router, type IRouter, type Request, type Response } from "express";
import { evaluateMasterDecision } from "../lib/masterDecisionEngine";
import { evaluateStatistical } from "../lib/statisticalBrain";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";

interface DecisionRouterDependencies {
  resolveUserId?: (request: Request) => string | undefined;
  entitlementCheck?: typeof hasStrategyEntitlement;
}

function clerkUserId(req: Request): string | undefined {
  try {
    const auth = getAuth(req);
    const claimUserId = auth?.sessionClaims?.userId;
    return typeof claimUserId === "string"
      ? claimUserId
      : (auth?.userId ?? undefined);
  } catch {
    return undefined;
  }
}

export function createDecisionRouter(
  dependencies: DecisionRouterDependencies = {},
): IRouter {
  const router: IRouter = Router();
  const resolveUserId = dependencies.resolveUserId ?? clerkUserId;
  const entitlementCheck = dependencies.entitlementCheck ?? hasStrategyEntitlement;

  router.get("/decision/schema", (_req, res) => {
    res.json({
      version: "7.1",
      horizons: ["intraday", "swing", "position"],
      decisions: ["BUY", "SELL", "WAIT", "NO_TRADE"],
      philosophy: {
        performance: "Soft guards reduce size before suppressing valid opportunities.",
        safety: "Hard vetoes are reserved for extreme capital, execution or data-quality conditions.",
        missingData: "Available brain weights are re-normalized instead of forcing NO_TRADE.",
      },
      hardVetoDefaults: {
        dailyLossPct: 4,
        drawdownPct: 10,
        volatilityShockMultiple: 4,
        spreadMultiple: 4,
        slippageMultiple: 4,
        brokerDisconnected: true,
        staleOrInvalidData: true,
      },
      actionBands: {
        buyAtOrAbove: 66,
        sellAtOrBelow: 34,
        otherwise: "WAIT",
      },
    });
  });

  router.post("/statistical/evaluate", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!(await requireEntitlement(userId, entitlementCheck, res))) return;
    try {
      res.json(evaluateStatistical(req.body ?? {}));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Input statistico non valido" });
    }
  });

  router.post("/decision/evaluate", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!(await requireEntitlement(userId, entitlementCheck, res))) return;
    try {
      const horizon = req.body?.horizon;
      if (!(["intraday", "swing", "position"] as const).includes(horizon)) {
        res.status(400).json({ error: "horizon deve essere intraday, swing o position" });
        return;
      }
      if (!req.body?.technical || !req.body?.macroNews) {
        res.status(400).json({ error: "technical e macroNews sono obbligatori" });
        return;
      }
      res.json(evaluateMasterDecision(req.body));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Input decisionale non valido" });
    }
  });

  return router;
}

async function requireEntitlement(
  userId: string,
  entitlementCheck: typeof hasStrategyEntitlement,
  res: Response,
): Promise<boolean> {
  try {
    if (await entitlementCheck(userId, "FIVE_BRAINS_STRATEGY")) return true;
    res.status(403).json({ error: "Strategy DEMO entitlement required." });
  } catch {
    res.status(503).json({
      error: "Strategy entitlement service unavailable; access denied.",
    });
  }
  return false;
}

export default createDecisionRouter();