import { and, eq } from "drizzle-orm";
import { db, strategyEntitlementsTable } from "@workspace/db";

/**
 * Registry of strategy-level DEMO entitlements. Add future strategy IDs here;
 * LIVE remains unavailable regardless of a user's entitlement state.
 *
 * Entitlement is deliberately not a run-mode setting: it only answers whether
 * a user may access that strategy's DEMO capability.
 */
export const STRATEGY_ENTITLEMENT_REGISTRY = {
  FIVE_BRAINS_STRATEGY: {
    demoEntitlement: true,
    liveEnabled: false,
  },
  BERTO_GOLDEN_SETUP: {
    demoEntitlement: true,
    liveEnabled: false,
  },
} as const satisfies Record<string, { demoEntitlement: boolean; liveEnabled: false }>;

export type StrategyEntitlementId = keyof typeof STRATEGY_ENTITLEMENT_REGISTRY;

export function isStrategyEntitlementId(
  strategyId: string,
): strategyId is StrategyEntitlementId {
  return Object.hasOwn(STRATEGY_ENTITLEMENT_REGISTRY, strategyId);
}

/** Parse server configuration only. An unset or empty allowlist denies all. */
export function isStrategyEntitlementAdmin(
  userId: string | undefined,
  configuredAllowlist = process.env.ADMIN_CLERK_USER_IDS,
): boolean {
  if (!userId || !configuredAllowlist) return false;
  return configuredAllowlist
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(userId);
}

export function demoEntitlementEnabled(
  row: { enabled: boolean } | undefined,
): boolean {
  return row?.enabled ?? false;
}

/** Missing rows and unrecognized strategies are denied by default. */
export async function hasStrategyEntitlement(
  userId: string | undefined,
  strategyId: string,
): Promise<boolean> {
  if (!userId || !isStrategyEntitlementId(strategyId)) return false;

  const [row] = await db
    .select({ enabled: strategyEntitlementsTable.enabled })
    .from(strategyEntitlementsTable)
    .where(and(
      eq(strategyEntitlementsTable.userId, userId),
      eq(strategyEntitlementsTable.strategyId, strategyId),
    ));

  return demoEntitlementEnabled(row);
}