import { getAuth } from "@clerk/express";
import { Router, type IRouter, type Request } from "express";
import {
  DEMO_CYCLE_STRATEGIES,
  strategyDemoCycleService,
  type DemoCycleAdapter,
  type DemoCycleRepository,
  redactDemoCycleStatusForEntitlements,
  StrategyDemoCycleService as CycleService,
  type StrategyDemoCycleService,
} from "../lib/strategyDemoCycle";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";
import { mt5BridgeAdapter } from "../lib/broker/mt5-bridge-adapter";
import {
  saveDemoCycleSchedule,
  type DemoCycleScheduleInput,
} from "../lib/strategyDemoScheduler";
import { getFiveBrainsFeedReadiness } from "../lib/fiveBrainsFeeds";

interface StrategyDemoCycleRouterDependencies {
  adapter?: DemoCycleAdapter;
  repository?: DemoCycleRepository;
  service?: StrategyDemoCycleService;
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

export function createStrategyDemoCycleRouter(
  dependencies: StrategyDemoCycleRouterDependencies = {},
): IRouter {
  const router: IRouter = Router();
  const resolveUserId = dependencies.resolveUserId ?? clerkUserId;
  const entitlementCheck = dependencies.entitlementCheck ?? hasStrategyEntitlement;
  const service = dependencies.service ?? (
    dependencies.adapter || dependencies.repository
      ? new CycleService({
          adapter: dependencies.adapter ?? mt5BridgeAdapter,
          repository: dependencies.repository,
        })
      : strategyDemoCycleService
  );

  router.get("/strategy-demo/cycle/status", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    try {
      const grants = await Promise.all(
        DEMO_CYCLE_STRATEGIES.map((strategy) => entitlementCheck(userId, strategy)),
      );
      const entitlements = {
        BERTO_GOLDEN_SETUP: grants[0] === true,
        FIVE_BRAINS_STRATEGY: grants[1] === true,
      };
      const status = Object.values(entitlements).some(Boolean)
        ? await service.getStatus(userId)
        : {};
      res.json({
        mode: "DEMO",
        ...redactDemoCycleStatusForEntitlements(status, entitlements),
        sourceReadiness: {
          accountSnapshot: "requires_explicit_account_binding",
          nativeM1: "requires_verified_bridge_symbol_and_recent_candles",
          previousSessionM1: "requires_explicit_prior_session_kind_and_complete_continuous_M1_from_NY_open_through_close",
          qqqPreviousDaily: "requires_explicit_licensed_verified_feed_configuration",
          macroNews: getFiveBrainsFeedReadiness("US500").providers.macroCalendar,
          fundamentals: getFiveBrainsFeedReadiness("US500").providers.fundamentals,
          statistical: getFiveBrainsFeedReadiness("US500").providers.statistical,
          executableHistoricalCosts: "WAIT_DATA_NO_VERIFIED_OPEN_CLOSE_COST_PROVIDER",
          scheduler: "persistent_per_user_configuration_and_database_lease_worker",
        },
        entitlements: Object.fromEntries(DEMO_CYCLE_STRATEGIES.map((strategy, index) => [
          strategy,
          grants[index] === true,
        ])),
      });
    } catch {
      res.status(503).json({ error: "DEMO cycle state storage or entitlement service is unavailable." });
    }
  });

  router.post("/strategy-demo/account-binding", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!isAccountBindingAdmin(userId)) {
      res.status(403).json({ error: "DEMO account binding is restricted to an allowlisted administrator self-binding." });
      return;
    }
    if (!(await requireAnyEntitlement(userId, entitlementCheck, res))) return;
    const accountId = req.body?.accountId;
    if (typeof accountId !== "string" || !accountId.trim()) {
      res.status(400).json({ error: "Explicit accountId is required for DEMO account binding." });
      return;
    }
    try {
      await service.bindAccount(userId, accountId);
      res.status(201).json({
        mode: "DEMO",
        accountId,
        bound: true,
        executionEnabled: false,
        liveEnabled: false,
      });
    } catch (error) {
      res.status(409).json({
        error: error instanceof Error ? error.message : "Account binding could not be verified.",
      });
    }
  });

  router.post("/strategy-demo/cycle", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    let grants: Record<(typeof DEMO_CYCLE_STRATEGIES)[number], boolean>;
    try {
      const values = await Promise.all(DEMO_CYCLE_STRATEGIES.map((strategy) =>
        entitlementCheck(userId, strategy),
      ));
      grants = {
        BERTO_GOLDEN_SETUP: values[0] === true,
        FIVE_BRAINS_STRATEGY: values[1] === true,
      };
    } catch {
      res.status(503).json({ error: "Strategy entitlement service unavailable; DEMO access denied." });
      return;
    }
    if (!Object.values(grants).some(Boolean)) {
      res.status(403).json({ error: "At least one strategy DEMO entitlement is required." });
      return;
    }
    try {
      const result = await service.run(userId, {
        symbol: req.body?.symbol,
        from: req.body?.from,
        to: req.body?.to,
        sessionDate: req.body?.sessionDate,
        previousSessionDate: req.body?.previousSessionDate,
        previousSessionKind: req.body?.previousSessionKind,
        previousSessionFrom: req.body?.previousSessionFrom,
        previousSessionTo: req.body?.previousSessionTo,
        sessionKind: req.body?.sessionKind,
      }, grants);
      res.json(result);
    } catch (error) {
      res.status(409).json({
        error: error instanceof Error ? error.message : "DEMO evaluation cycle is unavailable.",
        mode: "DEMO",
        executionEnabled: false,
        liveEnabled: false,
      });
    }
  });

  router.put("/strategy-demo/schedule", async (req, res): Promise<void> => {
    const userId = resolveUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const schedule = req.body as DemoCycleScheduleInput;
    if (schedule?.enabled === true && !(await requireAnyEntitlement(userId, entitlementCheck, res))) {
      return;
    }
    try {
      await saveDemoCycleSchedule(userId, schedule);
      res.status(200).json({
        mode: "DEMO",
        saved: true,
        enabled: schedule.enabled,
        executionEnabled: false,
        liveEnabled: false,
      });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "DEMO schedule configuration is invalid.",
      });
    }
  });
  return router;
}

function isAccountBindingAdmin(userId: string): boolean {
  return (process.env["STRATEGY_DEMO_ACCOUNT_BINDING_ADMIN_IDS"] ?? "")
    .split(",")
    .some((candidate) => candidate.trim() === userId);
}

async function requireAnyEntitlement(
  userId: string,
  entitlementCheck: typeof hasStrategyEntitlement,
  res: import("express").Response,
): Promise<boolean> {
  try {
    const grants = await Promise.all(DEMO_CYCLE_STRATEGIES.map((strategy) =>
      entitlementCheck(userId, strategy),
    ));
    if (grants.some((grant) => grant === true)) return true;
    res.status(403).json({ error: "Strategy DEMO entitlement required." });
  } catch {
    res.status(503).json({ error: "Strategy entitlement service unavailable; DEMO access denied." });
  }
  return false;
}

export default createStrategyDemoCycleRouter();