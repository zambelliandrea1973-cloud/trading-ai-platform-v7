import { getAuth } from "@clerk/express";
import { Router, type Request } from "express";
import { SaveBertoSettingsBody } from "@workspace/api-zod";
import type { OperationalReadinessItem, StrategyOperationalStatus } from "@workspace/api-zod";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";
import {
  BertoSettingsConflict,
  persistBertoSettings,
  readBertoConfiguration,
} from "../lib/bertoSettingsStore";
import { getNyseSession } from "../lib/nyseCalendar";
import { getFiveBrainsFeedReadiness, refreshFiveBrainsPublicFundamentals } from "../lib/fiveBrainsFeeds";
import { mt5BridgeAdapter } from "../lib/broker/mt5-bridge-adapter";
import { getBoundBertoTrialProgress } from "../lib/broker/demo-readiness-store";
import { strategyDemoCycleService } from "../lib/strategyDemoCycle";

function resolveUserId(req: Request): string | undefined {
  try {
    const auth = getAuth(req);
    const claim = auth.sessionClaims?.userId;
    return typeof claim === "string" ? claim : auth.userId ?? undefined;
  } catch { return undefined; }
}

export function operationalNyseSession(now = new Date()): StrategyOperationalStatus["session"] {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const result = getNyseSession(date);
  return result.state === "READY"
    ? { date, kind: result.session.kind, openAt: result.session.openAt ?? null,
      forcedExitAt: result.session.forcedExitAt ?? null }
    : { date, kind: "UNKNOWN", openAt: null, forcedExitAt: null };
}

/** Readiness is information, never an order authorization or a client-supplied review. */
const router = Router();
router.get("/strategy-demo/operational-status", async (req, res) => {
  const userId = resolveUserId(req);
  if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
  try {
    const [berto, brains] = await Promise.all([
      hasStrategyEntitlement(userId, "BERTO_GOLDEN_SETUP"),
      hasStrategyEntitlement(userId, "FIVE_BRAINS_STRATEGY"),
    ]);
    // Settings are BERTO-owned. Five-Brains-only users must not receive this surface.
    if (!berto) { res.status(403).json({ error: "BERTO DEMO entitlement required" }); return; }
    const config = await readBertoConfiguration(userId);
    const broker = await mt5BridgeAdapter.getStatus();
    const { reason: trialReason, ...trial } = await getBoundBertoTrialProgress(userId);
    let windowMetrics: StrategyOperationalStatus["windowMetrics"] = null;
    try {
      windowMetrics = await strategyDemoCycleService.getScheduledWindowMetrics(userId);
    } catch (error) {
      req.log.warn({ error }, "Scheduled-window metrics are unavailable");
    }
    if (brains) await refreshFiveBrainsPublicFundamentals("US500");
    const providers = getFiveBrainsFeedReadiness("US500").providers;
    const fiveBrainsReadiness: OperationalReadinessItem[] = brains
      ? Object.entries(providers).map(([id, provider]) => ({
        id,
        state: provider.health === "OK" ? "VERIFIED" as const : "WAIT" as const,
        detail: provider.detail,
      }))
      : [{ id: "entitlement", state: "BLOCKED", detail: "FIVE_BRAINS_STRATEGY DEMO entitlement required." }];
    const status: StrategyOperationalStatus = {
      liveEnabled: false,
      brokerOrdersEnabled: false,
      internalDemoOnly: true,
      ...config,
      session: operationalNyseSession(),
      readiness: [
        { id: "settings", state: "VERIFIED", detail: "User-owned settings are validated and persisted; this does not authorize execution." },
        { id: "source_congruence", state: "WAIT", detail: "The approved original-source range rule blocks at or above the configured threshold. Bar coverage, broker protections and terminal conformity still require independent validation." },
        { id: "axi_bridge", state: broker.connected ? "WAIT" : "BLOCKED", detail: broker.connected
          ? "Bridge is reachable; native account, DEMO type, contract and protection checks still require terminal validation."
          : "Axi bridge is not connected; no terminal operation has been verified." },
        { id: "mt4_mt5", state: "WAIT", detail: "Separate adapters are prepared; terminal compilation and actual MT4/MT5 order placement are not verified." },
        { id: "comparison_currency", state: "WAIT", detail: "Comparison P&L currently supports verified USD accounts only. Non-USD accounts return WAIT; FX metadata alone does not establish operational currency support." },
        { id: "broker_execution", state: "BLOCKED", detail: "No order route or automated broker runner is enabled. Server-side SL, reconnection and session liquidation must pass on the actual DEMO terminal first." },
        ...(trialReason ? [{
          id: "demo_trial_scope",
          state: "WAIT" as const,
          detail: "No unique caller-owned broker connection with freshly verified DEMO terminal identity is available; simulated trades cannot start the trial.",
        }] : []),
      ],
      fiveBrainsReadiness,
      // The durable store counts only broker-confirmed real DEMO fills and closes.
      trial,
      windowMetrics,
    };
    res.json(status);
  } catch {
    res.status(503).json({ error: "Operational settings, entitlement or broker-readiness storage is unavailable." });
  }
});

router.put("/strategy-demo/berto-settings", async (req, res) => {
  const userId = resolveUserId(req);
  if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
  try {
    if (!(await hasStrategyEntitlement(userId, "BERTO_GOLDEN_SETUP"))) {
      res.status(403).json({ error: "BERTO DEMO entitlement required" }); return;
    }
    const parsed = SaveBertoSettingsBody.strict().safeParse(req.body);
    if (!parsed.success || parsed.data.fixedLots > parsed.data.maximumLots) {
      res.status(400).json({ error: "Invalid BERTO settings; fixed lots cannot exceed maximum lots." }); return;
    }
    res.json(await persistBertoSettings(userId, parsed.data));
  } catch (error) {
    if (error instanceof BertoSettingsConflict) {
      res.status(409).json({ error: error.message }); return;
    }
    res.status(503).json({ error: "Persistent settings storage is unavailable; execution remains disabled." });
  }
});

export default router;