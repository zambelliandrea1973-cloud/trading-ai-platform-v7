import { and, eq, sql } from "drizzle-orm";
import { db, bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders, mt5OutboundCommandsTable as commands } from "@workspace/db";
import type { BertoVariantInfo, BertoVariantsStatus } from "@workspace/api-zod";
import { BERTO_RULES } from "./bertoGoldenSetup";
import { BERTO_MAIN_ID, allVariantIds, GUIDE_METHODS, isGuideMethod, bertoProfile, bertoProfileSettings, bertoStatePath,
  type BertoProfileId } from "./berto-profiles";
import { getBertoSettings } from "./bertoSettingsStore";
import { getBertoDemoReport } from "./berto-demo-report";
import { bertoVariantMetrics } from "./berto-variant-metrics";
import { digest, validateNativeBertoState } from "./berto-demo-runtime";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { Mt5OutboundService } from "./broker/outbound-store";
import { createDeviceAdapter } from "./broker/execution-device";
import { requireFlatNativeState, requireOnlineDemoDevice, requirePausedExecution } from "./broker/execution-device-policy";

export async function getBertoVariants(userId: string): Promise<BertoVariantsStatus> {
  const [storedRuns, devices, mainSettings] = await Promise.all([
    db.select().from(runs).where(eq(runs.userId, userId)),
    mt5OutboundStore.listDevices(userId), getBertoSettings(userId),
  ]);
  const info = async (strategyId: BertoProfileId): Promise<BertoVariantInfo> => {
    const profile = bertoProfile(strategyId), run = storedRuns.find(r => r.strategyId === strategyId);
    const report = await getBertoDemoReport(userId, strategyId);
    const state = run?.state as { initialBalance?: number; connectionVerifiedAt?: string } | undefined;
    return {
      strategyId, label: profile.label, settings: bertoProfileSettings(strategyId, mainSettings),
      methodNumber: strategyId === BERTO_MAIN_ID ? 1 : strategyId === "BERTO_VARIANT_2" ? 2 : GUIDE_METHODS[strategyId].number,
      symbol: isGuideMethod(strategyId) ? GUIDE_METHODS[strategyId].symbol : "US500",
      guideVersion: isGuideMethod(strategyId) ? GUIDE_METHODS[strategyId].version : "4.50",
      stopRule: isGuideMethod(strategyId) ? GUIDE_METHODS[strategyId].stop : "13 punti",
      trailingRule: isGuideMethod(strategyId) ? GUIDE_METHODS[strategyId].trailing : `${bertoProfileSettings(strategyId, mainSettings).trailingDistancePoints} punti`,
      exitRule: isGuideMethod(strategyId) ? GUIDE_METHODS[strategyId].exit : strategyId === BERTO_MAIN_ID ? "21:55 Europe/Rome" : "15:55 America/New_York",
      riskBasis: strategyId === "BERTO_FADE_QQQ" ? "LEVEL_GROUP" : "TRADE",
      guideRules: isGuideMethod(strategyId) ? [...GUIDE_METHODS[strategyId].rules] : ["Breakout sui livelli QQQ; un trade per livello; dati nativi e rischio verificati."],
      settingsLocked: profile.guideStandard, report, metrics: bertoVariantMetrics(report, state?.initialBalance),
      deviceId: run?.deviceId ?? null,
      displayName: devices.find(d => d.deviceId === run?.deviceId)?.displayName ?? null,
      accountId: run?.accountId ?? null, connectionVerifiedAt: state?.connectionVerifiedAt ?? null,
    };
  };
  const [main, ...variants] = await Promise.all([info(BERTO_MAIN_ID), ...allVariantIds.map(info)]);
  return { liveEnabled: false, executionMode: "AXI_DEMO", main: main!, variants,
    devices: devices.filter(d => d.status === "paired").map(d => ({
      deviceId: d.deviceId, displayName: d.displayName || "PC senza nome",
      online: !!d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() <= 30_000 &&
        d.lastSeenAt.getTime() <= Date.now() + 5000,
    })),
    verdict: Math.min(main!.metrics.closedTrades, ...variants.map(v => v.metrics.closedTrades)) < 100
      ? "INSUFFICIENT_DATA" : "NO_AUTOMATIC_VERDICT",
    minimumClosedTradesForReview: 100 };
}

/** Owner-triggered read qualification. It does not enqueue execution commands. */
export async function verifyBertoVariant(userId: string, strategyId: BertoProfileId, deviceId: string) {
  const profile = bertoProfile(strategyId);
  if (!profile.guideStandard) throw new Error("BERTO principale mantiene l'associazione in Preferenze.");
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), 868450)`);
    const [existing] = await tx.select().from(runs).where(and(eq(runs.userId, userId),
      eq(runs.strategyId, strategyId)));
    const [unresolved] = await tx.select().from(orders).where(and(eq(orders.userId, userId),
      eq(orders.strategyId, strategyId), sql`${orders.status} NOT IN ('CLOSED','REJECTED','CANCELLED','EXPIRED')`)).limit(1);
    requirePausedExecution(existing?.state && (existing.state as { phase?: string }).phase === "READY_DEMO"
      ? { ...existing, state: { phase: "PAUSED" } } : existing, !!unresolved, false);
    const device = await mt5OutboundStore.getDevice(deviceId);
    if (!device || device.clerkUserId !== userId || device.status !== "paired") {
      throw new Error("Il PC deve essere associato al tuo utente. Nessuna associazione automatica.");
    }
    const deviceRuns = await tx.select().from(runs).where(and(eq(runs.userId, userId), eq(runs.deviceId, deviceId)));
    if (deviceRuns.some(r => r.strategyId !== strategyId && (r.enabled ||
      !["PAUSED", "READY_DEMO"].includes((r.state as { phase?: string }).phase ?? "")))) {
      throw new Error("Questo bridge è già operativo per BERTO. Per il confronto simultaneo serve un'altra associazione.");
    }
    const [inFlight] = await tx.select().from(commands).where(and(eq(commands.deviceId, deviceId),
      sql`${commands.path} LIKE 'berto/execute%'`, sql`${commands.status} IN ('queued','claimed')`,
      sql`${commands.expiresAt} > now()`)).limit(1);
    if (inFlight) throw new Error("Attendere la conclusione dei comandi broker prima di verificare l'associazione.");
    const account = await createDeviceAdapter(deviceId).getAccountSnapshot();
    requireOnlineDemoDevice(device, account);
    const native = validateNativeBertoState(await new Mt5OutboundService(mt5OutboundStore)
      .request(deviceId, bertoStatePath(strategyId), 10_000), account.externalAccountId!, new Date(), strategyId);
    requireFlatNativeState(native, account.externalAccountId!);
    const siblings = await tx.select().from(runs).where(and(eq(runs.userId, userId),
      eq(runs.accountId, account.externalAccountId!)));
    if (siblings.some(r => r.strategyId !== strategyId && (r.enabled ||
      !["PAUSED", "READY_DEMO"].includes((r.state as { phase?: string }).phase ?? "")))) {
      throw new Error("Questo conto è già usato da BERTO. Per operare insieme servono due conti DEMO separati.");
    }
    if (existing && existing.accountId !== account.externalAccountId) {
      throw new Error("Non è possibile sostituire il conto di una variante già associata: prima va chiuso e archiviato il confronto.");
    }
    const settings = bertoProfileSettings(strategyId);
    const previousState = existing?.state as { initialBalance?: number } | undefined;
    const state = { ...(existing?.state as object ?? {}), phase: "READY_DEMO",
      message: "Conto DEMO e supporto della strategia verificati. Nessun ordine autorizzato: avvio manuale richiesto.",
      settingsHash: digest({ rules: BERTO_RULES, settings }), initialBalance: previousState?.initialBalance ?? native.balance,
      currency: native.currency, connectionVerifiedAt: new Date().toISOString() };
    await tx.insert(runs).values({ userId, strategyId, deviceId, accountId: account.externalAccountId!,
      enabled: false, activatedAt: existing?.activatedAt ?? new Date(), state })
      .onConflictDoUpdate({ target: [runs.userId, runs.strategyId], set: { deviceId, state, error: null } });
  });
}
