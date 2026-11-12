import { createHash } from "node:crypto";

/**
 * Dedicated BERTO 10 command boundary, not registered with outbound transport.
 * A PAPER position is never an MT5 fill or permission to send an order.
 */
export const BERTO10_DEMO_ID = "BERTO10_DEMO" as const;
export const BERTO10_NATIVE_VERSION = "RESPINTA_ROTTURA15_NATIVE_V1" as const;
export type Berto10Method = "RESPINTA" | "REVERSAL" | "ROTTURA15";
export type Berto10NativeEntry = {
  strategyId: typeof BERTO10_DEMO_ID;
  rulesVersion: typeof BERTO10_NATIVE_VERSION;
  requestId: string;
  accountId: string;
  groupId: string;
  signalId: string;
  method: Berto10Method;
  leg: 1 | 2;
  symbol: "US500";
  side: "buy" | "sell";
  kind: "market" | "limit" | "stop";
  volume: number;
  price: number;
  stopLoss: number;
  takeProfit: number | null;
  quoteAt: string;
  signalAt: string;
  createdAt: string;
  expiresAt: string;
  exitAt: string;
};

type EntryInput = Omit<Berto10NativeEntry,
  "strategyId" | "rulesVersion" | "requestId" | "createdAt" | "expiresAt"> & {
  ownerId: string;
  activationId: string;
};

export type Berto10NativeProof = {
  accountId: string;
  environment: "DEMO";
  hedging: boolean;
  observedAt: string;
  localConsent: boolean;
  enabled: boolean;
  brokerSymbol: string;
  bid: number;
  ask: number;
  minimumLot: number;
  maximumLot: number;
  lotStep: number;
  /** Broker minimum pending-order distance, in symbol price units. */
  minimumOrderDistance: number;
  /** Actual MT5 calculation for this exact volume, entry and stop. */
  proposedLoss: number;
  proposedMargin: number;
  freeMargin: number;
  equity: number;
  balance: number;
  /** Includes filled legs, pending legs and reserved reversal risk. */
  otherGroupRisk: number;
  reservedReversalRisk: number;
  /** Per-cycle Risk Brain allowance after other account exposure. */
  remainingAccountRisk: number;
  riskApproved: boolean;
  foreignSymbolExposure: boolean;
  unresolvedSend: boolean;
  /** Fresh native open Respinta group; PDF §2.9 / MQ4 REnsureReverse. */
  parentGroup: {
    accountId: string;
    groupId: string;
    observedAt: string;
    side: "buy" | "sell";
    stopLoss: number;
    openPositionIds: string[];
  } | null;
};

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const positive = (n: number) => Number.isFinite(n) && n > 0;
const nonnegative = (n: number) => Number.isFinite(n) && n >= 0;
const age = (at: string, now: number, max: number) => {
  const timestamp = Date.parse(at);
  return Number.isFinite(timestamp) && now - timestamp >= 0 && now - timestamp <= max;
};

/** Identity survives a retry; refreshing a price must never mint a new entry. */
export function createBerto10NativeEntry(input: EntryInput, now: number): Berto10NativeEntry {
  if (!Number.isFinite(now) || !input.ownerId || !input.activationId ||
    !input.groupId || !input.signalId || !/^\d{1,20}$/.test(input.accountId) ||
    input.symbol !== "US500" || !["RESPINTA", "REVERSAL", "ROTTURA15"].includes(input.method) ||
    !["buy", "sell"].includes(input.side) || !["market", "limit", "stop"].includes(input.kind) ||
    ![1, 2].includes(input.leg) || (input.method !== "RESPINTA" && input.leg !== 1)) {
    throw new Error("BERTO10_INVALID_ENTRY_IDENTITY");
  }
  if (![input.volume, input.price, input.stopLoss].every(positive) ||
    (input.takeProfit !== null && !positive(input.takeProfit))) throw new Error("BERTO10_INVALID_PRICE_OR_VOLUME");
  const direction = input.side === "buy" ? 1 : -1;
  if ((input.price - input.stopLoss) * direction <= 0 ||
    (input.takeProfit !== null && (input.takeProfit - input.price) * direction <= 0)) {
    throw new Error("BERTO10_INVALID_PROTECTION");
  }
  if (!age(input.quoteAt, now, 10_000) || !age(input.signalAt, now, 120_000)) {
    throw new Error("BERTO10_STALE_ENTRY");
  }
  const exit = Date.parse(input.exitAt);
  if (!Number.isFinite(exit) || exit <= now || exit - now > 14 * 3_600_000) {
    throw new Error("BERTO10_INVALID_SESSION_EXIT");
  }
  const requiredKind = { RESPINTA: "limit", REVERSAL: "stop", ROTTURA15: "market" } as const;
  if (input.kind !== requiredKind[input.method]) throw new Error("BERTO10_INVALID_ORDER_KIND");
  const { ownerId, activationId, ...entry } = input;
  return {
    ...entry, strategyId: BERTO10_DEMO_ID, rulesVersion: BERTO10_NATIVE_VERSION,
    requestId: hash([BERTO10_DEMO_ID, BERTO10_NATIVE_VERSION, ownerId, input.accountId,
      activationId, input.groupId, input.signalId, input.method, input.leg]),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(Math.min(now + 10_000, exit)).toISOString(),
  };
}

/** All values must come from one account-bound native preflight, never PAPER P&L. */
export function qualifyBerto10NativeEntry(entry: Berto10NativeEntry, proof: Berto10NativeProof, now: number) {
  const reasons: string[] = [];
  if (proof.environment !== "DEMO" || proof.accountId !== entry.accountId || !proof.hedging ||
    !proof.enabled || !proof.localConsent || !proof.brokerSymbol) reasons.push("DEMO_AUTHORIZATION_UNVERIFIED");
  if (!age(proof.observedAt, now, 10_000) || !age(entry.quoteAt, now, 10_000) ||
    !age(entry.createdAt, now, 10_000) || !age(entry.signalAt, now, 120_000) ||
    !(Date.parse(entry.expiresAt) > now) || !(Date.parse(entry.exitAt) > now)) reasons.push("EXPIRED_EVIDENCE");
  if (![proof.bid, proof.ask, proof.minimumLot, proof.maximumLot, proof.lotStep,
    proof.equity, proof.balance, proof.proposedLoss, proof.proposedMargin].every(positive) ||
    ![proof.minimumOrderDistance, proof.freeMargin, proof.otherGroupRisk, proof.reservedReversalRisk,
      proof.remainingAccountRisk].every(nonnegative) || proof.ask < proof.bid) {
    reasons.push("INVALID_NATIVE_RISK_EVIDENCE");
  }
  if (proof.maximumLot < proof.minimumLot || entry.volume < proof.minimumLot ||
    entry.volume > proof.maximumLot || Math.abs(entry.volume / proof.lotStep -
      Math.round(entry.volume / proof.lotStep)) > 1e-6) reasons.push("INVALID_NATIVE_VOLUME");
  if (proof.foreignSymbolExposure) reasons.push("FOREIGN_US500_EXPOSURE");
  if (proof.unresolvedSend) reasons.push("RECONCILIATION_REQUIRED");
  if (entry.method === "REVERSAL") {
    const parent = proof.parentGroup;
    if (!parent || parent.accountId !== entry.accountId || parent.groupId !== entry.groupId ||
      !age(parent.observedAt, now, 10_000) || !parent.openPositionIds.length ||
      parent.openPositionIds.some(id => !id) ||
      !["buy", "sell"].includes(parent.side) || parent.side === entry.side ||
      !positive(parent.stopLoss) || Math.abs(parent.stopLoss - entry.price) > 1e-8) {
      reasons.push("OPEN_PARENT_NATIVE_GROUP_REQUIRED");
    }
  }
  const executable = entry.side === "buy" ? proof.ask : proof.bid;
  const direction = entry.side === "buy" ? 1 : -1;
  if (proof.ask - proof.bid > 3) reasons.push("SPREAD_LIMIT");
  if (entry.kind === "market" && Math.abs(executable - entry.price) > 1e-8) reasons.push("PRICE_RECALCULATION_REQUIRED");
  // No automatic conversion of an already-crossed limit into a market order.
  if (entry.kind === "limit" && (executable - entry.price) * direction <= 0) reasons.push("LIMIT_ALREADY_CROSSED");
  if (entry.kind === "limit" &&
    (executable - entry.price) * direction <= proof.minimumOrderDistance) reasons.push("PENDING_DISTANCE_LIMIT");
  // Original reversal is pre-armed at the group's stop, not sent at market
  // after a PAPER or native closure. A passed stop cannot be chased.
  if (entry.kind === "stop" &&
    (entry.price - executable) * direction <= proof.minimumOrderDistance) reasons.push("STOP_TOO_CLOSE_OR_CROSSED");
  const ceiling = Math.min(proof.equity, proof.balance) * (entry.method === "ROTTURA15" ? .0025 : .01);
  const groupRisk = proof.proposedLoss + proof.otherGroupRisk + proof.reservedReversalRisk;
  if (!proof.riskApproved || groupRisk > ceiling + 1e-8 ||
    proof.proposedLoss + proof.reservedReversalRisk > proof.remainingAccountRisk + 1e-8 ||
    proof.proposedMargin > proof.freeMargin) reasons.push("RISK_OR_MARGIN_LIMIT");
  return { allowed: reasons.length === 0, reasons, groupRisk, groupCeiling: ceiling };
}
