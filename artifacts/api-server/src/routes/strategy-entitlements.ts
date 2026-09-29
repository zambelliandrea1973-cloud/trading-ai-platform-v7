import { getAuth } from "@clerk/express";
import { eq } from "drizzle-orm";
import { Router, type IRouter, type Request } from "express";
import {
  db,
  strategyEntitlementAuditTable,
  strategyEntitlementsTable,
} from "@workspace/db";
import {
  isStrategyEntitlementAdmin,
  isStrategyEntitlementId,
  STRATEGY_ENTITLEMENT_REGISTRY,
  type StrategyEntitlementId,
} from "../lib/strategyEntitlements";

const router: IRouter = Router();

router.get("/strategy-entitlements", async (req, res): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  try {
    const statuses = await statusesForUser(userId);
    res.json({
      strategies: statuses,
      isAdmin: isStrategyEntitlementAdmin(userId),
    });
  } catch {
    res.status(503).json({ error: "Strategy entitlement storage is unavailable." });
  }
});

router.get("/admin/strategy-entitlements", async (req, res): Promise<void> => {
  const userId = authenticatedUserId(req);
  if (!userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (!isStrategyEntitlementAdmin(userId)) {
    res.status(403).json({ error: "Administrator access required." });
    return;
  }

  const targetUserId = queryString(req.query["userId"]);
  if (!targetUserId) {
    res.status(400).json({ error: "A userId query parameter is required." });
    return;
  }
  try {
    res.json({
      userId: targetUserId,
      strategies: await statusesForUser(targetUserId),
    });
  } catch {
    res.status(503).json({ error: "Strategy entitlement storage is unavailable." });
  }
});

router.put("/admin/strategy-entitlements/:strategy", async (req, res): Promise<void> => {
  const adminUserId = authenticatedUserId(req);
  if (!adminUserId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (!isStrategyEntitlementAdmin(adminUserId)) {
    res.status(403).json({ error: "Administrator access required." });
    return;
  }

  const strategyId = pathString(req.params["strategy"]);
  if (!strategyId || !isStrategyEntitlementId(strategyId)) {
    res.status(400).json({ error: "Unknown strategy entitlement." });
    return;
  }
  const body = req.body as Record<string, unknown> | null;
  const targetUserId = typeof body?.["userId"] === "string"
    ? body["userId"].trim()
    : "";
  if (!targetUserId || targetUserId.length > 256 || typeof body?.["enabled"] !== "boolean") {
    res.status(400).json({
      error: "Body must contain a non-empty userId and boolean enabled value.",
    });
    return;
  }

  try {
    await db.transaction(async (tx) => {
      await tx.insert(strategyEntitlementsTable)
        .values({
          userId: targetUserId,
          strategyId,
          enabled: body["enabled"] as boolean,
          updatedByAdminUserId: adminUserId,
        })
        .onConflictDoUpdate({
          target: [
            strategyEntitlementsTable.userId,
            strategyEntitlementsTable.strategyId,
          ],
          set: {
            enabled: body["enabled"] as boolean,
            updatedByAdminUserId: adminUserId,
            updatedAt: new Date(),
          },
        });
      await tx.insert(strategyEntitlementAuditTable).values({
        userId: targetUserId,
        strategyId,
        enabled: body["enabled"] as boolean,
        changedByAdminUserId: adminUserId,
      });
    });
    res.json({
      userId: targetUserId,
      strategyId,
      demoEnabled: body["enabled"],
      liveEnabled: false,
    });
  } catch {
    res.status(503).json({ error: "Strategy entitlement update could not be saved." });
  }
});

async function statusesForUser(userId: string): Promise<{
  strategyId: StrategyEntitlementId;
  demoEnabled: boolean;
  liveEnabled: false;
}[]> {
  const rows = await db
    .select({
      strategyId: strategyEntitlementsTable.strategyId,
      enabled: strategyEntitlementsTable.enabled,
    })
    .from(strategyEntitlementsTable)
    .where(eq(strategyEntitlementsTable.userId, userId));
  const enabledByStrategy = new Map(rows.map((row) => [row.strategyId, row.enabled]));

  return Object.keys(STRATEGY_ENTITLEMENT_REGISTRY).map((strategyId) => ({
    strategyId: strategyId as StrategyEntitlementId,
    demoEnabled: enabledByStrategy.get(strategyId) ?? false,
    liveEnabled: false,
  }));
}

function authenticatedUserId(req: Request): string | undefined {
  const auth = getAuth(req);
  const claimUserId = auth?.sessionClaims?.userId;
  return typeof claimUserId === "string" ? claimUserId : (auth?.userId ?? undefined);
}

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function pathString(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default router;