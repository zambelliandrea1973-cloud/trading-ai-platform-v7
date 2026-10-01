import { getAuth } from "@clerk/express";
import { Router, type IRouter, type Request } from "express";
import {
  createBertoDailyPlan,
  type BertoSessionKind,
  type PreviousUsSession,
  type QqqDailyCandle,
} from "../lib/bertoGoldenSetup";
import {
  buildComparisonSnapshot,
  COMPARISON_STRATEGIES,
  type ComparisonStrategy,
} from "../lib/strategyComparisonLab";
import { strategyComparisonStore } from "../lib/strategyComparisonStore";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";

interface StrategyComparisonRouterDependencies {
  resolveUserId?: (request: Request) => string | undefined;
  entitlementCheck?: typeof hasStrategyEntitlement;
  comparisonStore?: Pick<typeof strategyComparisonStore, "list">
    & Partial<Pick<typeof strategyComparisonStore, "listWithAudit">>;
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

export function createStrategyComparisonRouter(
  dependencies: StrategyComparisonRouterDependencies = {},
): IRouter {
  const router: IRouter = Router();
  const resolveUserId = dependencies.resolveUserId ?? clerkUserId;
  const entitlementCheck = dependencies.entitlementCheck ?? hasStrategyEntitlement;
  const comparisonStore = dependencies.comparisonStore ?? strategyComparisonStore;

  router.get("/strategy-comparison", async (req, res): Promise<void> => {
    const id = resolveUserId(req);
    if (!id) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    let grants: Record<ComparisonStrategy, boolean>;
    try {
      const enabled = await Promise.all(
        COMPARISON_STRATEGIES.map((strategy) =>
          entitlementCheck(id, strategy),
        ),
      );
      grants = {
        FIVE_BRAINS_STRATEGY: enabled[0] === true,
        BERTO_GOLDEN_SETUP: enabled[1] === true,
      };
    } catch {
      res.status(503).json({
        error: "Strategy entitlement service unavailable; access denied.",
      });
      return;
    }

    if (!COMPARISON_STRATEGIES.some((strategy) => grants[strategy])) {
      res.status(403).json({ error: "A strategy DEMO entitlement is required." });
      return;
    }

    const configured = Number(process.env["STRATEGY_LAB_INITIAL_CAPITAL"]);
    const initialCapital =
      Number.isFinite(configured) && configured > 0 ? configured : 5_000;
    try {
      const ledgerRead = grants.BERTO_GOLDEN_SETUP
        && typeof comparisonStore.listWithAudit === "function"
        ? await comparisonStore.listWithAudit(id)
        : undefined;
      const storedTrades = ledgerRead?.trades ?? await comparisonStore.list(id);
      const trades = storedTrades.filter((trade) => grants[trade.strategy]);
      const timestamps = trades
        .flatMap((trade) => [trade.openedAt, trade.closedAt])
        .sort();
      const snapshot = buildComparisonSnapshot(initialCapital, trades, {
        from: timestamps[0],
        to: timestamps.length ? timestamps[timestamps.length - 1] : undefined,
      });
      const strategies = Object.fromEntries(
        COMPARISON_STRATEGIES
          .filter((strategy) => grants[strategy])
          .map((strategy) => [strategy, snapshot.strategies[strategy]]),
      );
      res.json({
        mode: snapshot.mode,
        executionEnabled: snapshot.executionEnabled,
        sharedMarketData: snapshot.sharedMarketData,
        isolatedPortfolios: snapshot.isolatedPortfolios,
        decisionCrossInfluence: snapshot.decisionCrossInfluence,
        initialCapital: snapshot.initialCapital,
        period: snapshot.period,
        strategies,
        ...(grants.BERTO_GOLDEN_SETUP ? { bertoRules: snapshot.bertoRules } : {}),
        verdict: snapshot.verdict,
        minimumClosedTradesForReview: snapshot.minimumClosedTradesForReview,
        ...(grants.BERTO_GOLDEN_SETUP && ledgerRead ? {
          measurementAudit: {
            strategyId: "BERTO_GOLDEN_SETUP",
            includedVerifiedBertoRows: trades.filter(
              (trade) => trade.strategy === "BERTO_GOLDEN_SETUP",
            ).length,
            excludedBertoRows: ledgerRead.audit.excluded
              .filter((entry) => entry.strategy === "BERTO_GOLDEN_SETUP")
              .map((entry) => ({
                strategyId: "BERTO_GOLDEN_SETUP",
                externalTradeId: entry.externalTradeId,
                source: entry.source,
                reason: entry.reason,
              })),
          },
        } : {}),
        access: grants,
        persistence: { status: "healthy" },
      });
    } catch {
      res.status(503).json({
        error: "Strategy comparison storage is unavailable; access denied.",
      });
    }
  });

  router.post("/strategy-comparison/berto/plan", async (req, res): Promise<void> => {
    const id = resolveUserId(req);
    if (!id) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!(await requireEntitlement(
      id,
      "BERTO_GOLDEN_SETUP",
      entitlementCheck,
      res,
    ))) return;
    try {
      const qqq = readCandle(req.body?.qqq);
      const sessionOpen = finiteNumber(
        req.body?.sp500SessionOpen,
        "sp500SessionOpen",
      );
      const previousSession = readPreviousSession(req.body?.previousSession);
      const sessionKind = readSessionKind(req.body?.sessionKind);
      const depth =
        req.body?.depth === undefined
          ? 10
          : finiteInteger(req.body.depth, "depth");
      res.json(
        createBertoDailyPlan(qqq, sessionOpen, {
          previousSession,
          sessionKind,
          depth,
        }),
      );
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error ? error.message : "Invalid Berto plan input.",
      });
    }
  });

  return router;
}

async function requireEntitlement(
  userId: string,
  strategyId: ComparisonStrategy,
  entitlementCheck: typeof hasStrategyEntitlement,
  res: import("express").Response,
): Promise<boolean> {
  try {
    if (await entitlementCheck(userId, strategyId)) return true;
    res.status(403).json({ error: "Strategy DEMO entitlement required." });
  } catch {
    res.status(503).json({
      error: "Strategy entitlement service unavailable; access denied.",
    });
  }
  return false;
}

function readPreviousSession(value: unknown): PreviousUsSession {
  if (!value || typeof value !== "object")
    throw new Error("previousSession is required.");
  const row = value as Record<string, unknown>;
  return {
    high: finiteNumber(row.high, "previousSession.high"),
    low: finiteNumber(row.low, "previousSession.low"),
    close: finiteNumber(row.close, "previousSession.close"),
    complete: row.complete === true,
  };
}

function readSessionKind(value: unknown): BertoSessionKind {
  if (value === undefined) return "REGULAR";
  if (value === "REGULAR" || value === "HALF_DAY" || value === "CLOSED")
    return value;
  throw new Error("sessionKind must be REGULAR, HALF_DAY or CLOSED.");
}

function readCandle(value: unknown): QqqDailyCandle {
  if (!value || typeof value !== "object")
    throw new Error("qqq candle is required.");
  const row = value as Record<string, unknown>;
  return {
    open: finiteNumber(row.open, "qqq.open"),
    high: finiteNumber(row.high, "qqq.high"),
    low: finiteNumber(row.low, "qqq.low"),
    close: finiteNumber(row.close, "qqq.close"),
  };
}

function finiteNumber(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label} must be finite.`);
  return parsed;
}

function finiteInteger(value: unknown, label: string): number {
  const parsed = finiteNumber(value, label);
  if (!Number.isInteger(parsed))
    throw new Error(`${label} must be an integer.`);
  return parsed;
}

export default createStrategyComparisonRouter();
