import { getAuth } from "@clerk/express";
import { Router, type IRouter, type Request, type Response } from "express";
import { evaluateMasterDecision } from "../lib/masterDecisionEngine";
import { evaluateStatistical } from "../lib/statisticalBrain";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";
import { collectFiveBrainsFeeds } from "../lib/fiveBrainsFeeds";
import { evaluateVerifiedFiveBrainsDemo } from "../lib/strategyDemo";
import { db, fiveBrainsEvaluationsTable, fiveBrainsVirtualMarksTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { mt5BridgeAdapter } from "../lib/broker/mt5-bridge-adapter";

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
      verifiedFeeds: {
        refreshIntervalSeconds: 60,
        macroFeed: "FIVE_BRAINS_MACRO_FEED_URL (HTTPS JSON: symbol, observedAt, sourceUrl, events: [{at, impact}])",
        fundamentalsFeed: "FIVE_BRAINS_FUNDAMENTALS_FEED_URL (HTTPS JSON: symbol, observedAt, sourceUrl, metrics)",
        policy: "All six verified inputs must be fresh for an indicative virtual entry. LIVE is disabled.",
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

  router.post("/decision/verified/evaluate", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
    if (!(await requireEntitlement(userId, entitlementCheck, res))) return;
    const { accountId, symbol, comparisonSymbol, horizon } = req.body ?? {};
    if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(accountId)
      || typeof symbol !== "string" || !/^[A-Za-z0-9._-]{2,24}$/.test(symbol)
      || typeof comparisonSymbol !== "string" || !/^[A-Za-z0-9._-]{2,24}$/.test(comparisonSymbol)
      || symbol === comparisonSymbol || !["intraday", "swing", "position"].includes(horizon)) {
      res.status(400).json({ error: "Valid accountId, symbol, distinct comparisonSymbol and horizon required." });
      return;
    }
    try {
      const snapshot = await collectFiveBrainsFeeds({ accountId, symbol, comparisonSymbol, horizon });
      const evaluation = evaluateVerifiedFiveBrainsDemo(snapshot);
      // Do not claim a successful assessment if the append-only ledger cannot save it.
      const [row] = await db.insert(fiveBrainsEvaluationsTable).values({
        userId, accountId, symbol, evidence: evaluation,
      }).returning({ id: fiveBrainsEvaluationsTable.id });
      res.json({ id: row!.id, ...evaluation });
    } catch (error) {
      req.log?.error({ error }, "Verified Five Brains evaluation failed");
      res.status(503).json({ error: "Feed evaluation or durable ledger unavailable; no virtual proposal was recorded." });
    }
  });

  router.get("/decision/verified/evaluations", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
    if (!(await requireEntitlement(userId, entitlementCheck, res))) return;
    try {
      const rows = await db.select().from(fiveBrainsEvaluationsTable)
        .where(eq(fiveBrainsEvaluationsTable.userId, userId))
        .orderBy(desc(fiveBrainsEvaluationsTable.createdAt)).limit(100);
      const marks = await db.select().from(fiveBrainsVirtualMarksTable)
        .where(eq(fiveBrainsVirtualMarksTable.userId, userId))
        .orderBy(desc(fiveBrainsVirtualMarksTable.quoteAt)).limit(500);
      const latest = new Map<number, typeof marks[number]>();
      for (const mark of marks) if (!latest.has(mark.evaluationId)) latest.set(mark.evaluationId, mark);
      const outcomes = rows.flatMap((row) => {
        const mark = latest.get(row.id);
        return mark ? [{ evaluationId: row.id, returnPct: Number(mark.returnPct), quoteAt: mark.quoteAt }] : [];
      });
      res.json({ mode: "DEMO", liveEnabled: false, evaluations: rows,
        indicativePerformance: {
          markedCount: outcomes.length,
          positiveCount: outcomes.filter((outcome) => outcome.returnPct > 0).length,
          averageReturnPct: outcomes.length
            ? Number((outcomes.reduce((sum, outcome) => sum + outcome.returnPct, 0) / outcomes.length).toFixed(4)) : null,
          note: "Latest observed mark per proposal; not realized profit, fees or slippage.",
        }, outcomes });
    } catch {
      res.status(503).json({ error: "Evaluation ledger unavailable." });
    }
  });

  router.post("/decision/verified/evaluations/:id/mark", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
    if (!(await requireEntitlement(userId, entitlementCheck, res))) return;
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "Invalid evaluation id" }); return; }
    try {
      const [row] = await db.select().from(fiveBrainsEvaluationsTable)
        .where(and(eq(fiveBrainsEvaluationsTable.id, id), eq(fiveBrainsEvaluationsTable.userId, userId))).limit(1);
      if (!row) { res.status(404).json({ error: "Evaluation not found" }); return; }
      const recorded = row.evidence as {
        result?: { execution?: { virtualEntry?: number | null; direction?: string | null; observedAt?: string | null } };
      };
      const execution = recorded.result?.execution;
      if (!execution?.virtualEntry || !execution.observedAt || !["BUY", "SELL"].includes(execution.direction ?? "")) {
        res.json({ status: "NO_VIRTUAL_ENTRY", realized: false }); return;
      }
      const account = await mt5BridgeAdapter.getAccountSnapshot();
      if (account.externalAccountId !== row.accountId) {
        res.status(409).json({ error: "Connected account does not match recorded account." }); return;
      }
      const quote = (await mt5BridgeAdapter.getQuotes([row.symbol])).find((q) => q.symbol === row.symbol);
      if (!quote || Date.parse(quote.timestamp) <= Date.parse(execution.observedAt)
        || Date.now() - Date.parse(quote.timestamp) > 60_000 || !Number.isFinite(quote.bid)
        || !Number.isFinite(quote.ask) || quote.bid <= 0 || quote.ask < quote.bid) {
        res.json({ status: "WAIT_FOR_FRESH_QUOTE", realized: false }); return;
      }
      const exit = execution.direction === "BUY" ? quote.bid : quote.ask;
      const returnPct = (execution.direction === "BUY" ? 1 : -1) * (exit / execution.virtualEntry - 1) * 100;
      await db.insert(fiveBrainsVirtualMarksTable).values({
        evaluationId: row.id, userId, quoteAt: new Date(quote.timestamp),
        exitPrice: String(exit), returnPct: returnPct.toFixed(6),
      }).onConflictDoNothing();
      res.json({ status: "MARK_TO_MARKET", realized: false, entry: execution.virtualEntry,
        exit, quoteAt: quote.timestamp, returnPct: Number(returnPct.toFixed(4)),
        note: "Indicative bid/ask return before fees and slippage; not an actual or simulated fill." });
    } catch {
      res.status(503).json({ error: "Broker quote or evaluation ledger unavailable." });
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