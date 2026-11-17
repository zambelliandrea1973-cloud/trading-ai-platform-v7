import { and, eq, sql } from "drizzle-orm";
import { db, bertoDemoRunsTable as runs, bertoDemoOrdersTable as orders, mt5OutboundCommandsTable as commands } from "@workspace/db";
import type { BertoVariantInfo, BertoVariantsStatus } from "@workspace/api-zod";
import { BERTO_RULES } from "./bertoGoldenSetup";
import { BERTO_DAX_DEMO_ID, BERTO_MAIN_ID, allVariantIds, bertoProfile, bertoProfileSettings, bertoStatePath,
  GUIDE_METHODS, type BertoProfileId } from "./berto-profiles";
import { getBertoSettings } from "./bertoSettingsStore";
import { getBertoDemoReport, projectNativeOrder } from "./berto-demo-report";
import { archiveComparisonPeriods, buildComparisonHistory, commonComparison } from "./berto-comparison-history";
import { bertoVariantMetrics } from "./berto-variant-metrics";
import { digest, safeBertoSibling, validateNativeBertoState } from "./berto-demo-runtime";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";
import { Mt5OutboundService } from "./broker/outbound-store";
import { createDeviceAdapter } from "./broker/execution-device";
import { requireFlatNativeState, requireOnlineDemoDevice, requirePausedExecution } from "./broker/execution-device-policy";

export async function getBertoVariants(userId: string): Promise<BertoVariantsStatus> {
  const [storedRuns, devices, mainSettings, storedOrders] = await Promise.all([
    db.select().from(runs).where(eq(runs.userId, userId)),
    mt5OutboundStore.listDevices(userId), getBertoSettings(userId),
    db.select().from(orders).where(eq(orders.userId, userId)),
  ]);
  const info = async (strategyId: BertoProfileId): Promise<BertoVariantInfo> => {
    const profile = bertoProfile(strategyId), run = storedRuns.find(r => r.strategyId === strategyId);
    const report = await getBertoDemoReport(userId, strategyId);
    const state = run?.state as { initialBalance?: number; connectionVerifiedAt?: string } | undefined;
    const guide = strategyId === BERTO_DAX_DEMO_ID ? GUIDE_METHODS.BERTO_DAX_0910 : undefined;
    return {
      strategyId, label: profile.label, settings: bertoProfileSettings(strategyId, mainSettings),
      methodNumber: guide?.number ?? (strategyId === BERTO_MAIN_ID ? 1 : 2),
      symbol: guide?.symbol ?? profile.symbol, guideVersion: guide?.version ?? "4.50",
      ...(guide ? { stopRule: guide.stop, trailingRule: guide.trailing, exitRule: guide.exit,
        riskBasis: "TRADE" as const, guideRules: [...guide.rules] } : {}),
      settingsLocked: profile.guideStandard, report, metrics: bertoVariantMetrics(report, state?.initialBalance),
      deviceId: run?.deviceId ?? null,
      displayName: devices.find(d => d.deviceId === run?.deviceId)?.displayName ?? null,
      accountId: run?.accountId ?? null, connectionVerifiedAt: state?.connectionVerifiedAt ?? null,
      history: buildComparisonHistory(report, archiveComparisonPeriods(run),
        storedOrders.filter(o => o.strategyId === strategyId).map(projectNativeOrder)),
    };
  };
  const [main, ...variants] = await Promise.all([info(BERTO_MAIN_ID), ...allVariantIds.map(info)]);
  const comparisons = variants.map(v => commonComparison(v.strategyId, main!.history!, v.history!,
    main!.report, v.report,
    storedOrders.filter(o => o.strategyId === BERTO_MAIN_ID).map(projectNativeOrder),
    storedOrders.filter(o => o.strategyId === v.strategyId).map(projectNativeOrder)));
  return { liveEnabled: false, executionMode: "AXI_DEMO", main: main!, variants,
    commonComparisons: comparisons,
    devices: devices.filter(d => d.status === "paired").map(d => ({
      deviceId: d.deviceId, displayName: d.displayName || "PC senza nome",
      online: !!d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() <= 30_000 &&
        d.lastSeenAt.getTime() <= Date.now() + 5000,
    })),
    verdict: !comparisons.length || comparisons.some(c => Math.min(
      c.days.reduce((sum, day) => sum + day.main.closedTrades, 0),
      c.days.reduce((sum, day) => sum + day.variant.closedTrades, 0)) < 100)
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
    const [inFlight] = await tx.select().from(commands).where(and(eq(commands.deviceId, deviceId),
      sql`${commands.path} LIKE 'berto/execute%'`, sql`${commands.status} IN ('queued','claimed')`,
      sql`((${commands.status} = 'queued' AND ${commands.expiresAt} > now())
        OR (${commands.status} = 'claimed' AND
          (${commands.resultCollectionUntil} IS NULL OR ${commands.resultCollectionUntil} > now())))`)).limit(1);
    if (inFlight) throw new Error("Attendere la conclusione dei comandi broker prima di verificare l'associazione.");
    const account = await createDeviceAdapter(deviceId).getAccountSnapshot();
    requireOnlineDemoDevice(device, account);
    const native = validateNativeBertoState(await new Mt5OutboundService(mt5OutboundStore)
      .request(deviceId, bertoStatePath(strategyId), 10_000), account.externalAccountId!, new Date(), strategyId);
    if (strategyId === BERTO_DAX_DEMO_ID &&
      (native.marketOccupancy!.orders !== 0 || native.marketOccupancy!.positions !== 0)) {
      throw new Error("BERTO 3 non verificato: il simbolo DAX ha già ordini o posizioni aperti.");
    }
    requireFlatNativeState(native, account.externalAccountId!);
    const siblings = await tx.select().from(runs).where(and(eq(runs.userId, userId),
      eq(runs.accountId, account.externalAccountId!)));
    for (const sibling of siblings.filter(r => r.strategyId !== strategyId)) {
      if (!await safeBertoSibling(userId, strategyId, deviceId, account.externalAccountId!,
        native.brokerSymbol, sibling)) {
        throw new Error("Questo conto è già usato da un'altra strategia BERTO. Solo BERTO 1 e BERTO 3 possono condividere lo stesso PC e conto DEMO, su simboli distinti.");
      }
    }
    for (const sibling of deviceRuns.filter(r => r.strategyId !== strategyId)) {
      if (!await safeBertoSibling(userId, strategyId, deviceId, account.externalAccountId!,
        native.brokerSymbol, sibling) && (sibling.enabled ||
          !["PAUSED", "READY_DEMO"].includes((sibling.state as { phase?: string }).phase ?? ""))) {
        throw new Error("Questo bridge è già operativo per un'altra strategia. Solo BERTO 1 e BERTO 3 possono condividere il PC e il conto DEMO.");
      }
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
