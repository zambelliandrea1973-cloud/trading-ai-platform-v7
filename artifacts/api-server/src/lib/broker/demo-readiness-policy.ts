import type {
  AccountSnapshot,
  BrokerTerminalType,
  DemoBrokerOrderRequest,
} from "./contract";

export type DemoReviewResult = "unknown" | "passed" | "failed";
export type DemoQualificationState =
  | "prepared_not_terminal_verified"
  | "review_required"
  | "awaiting_demo_evidence"
  | "qualifying"
  | "qualified"
  | "blocked";

export interface DemoQualificationEvidence {
  kind: "fill" | "closed_position";
  evidenceId: string;
  userId: string;
  tradingAccountId: string;
  brokerConnectionId: string;
  externalAccountId: string;
  strategyId: string;
  terminalType: Exclude<BrokerTerminalType, "UNKNOWN">;
  orderId: string;
  positionId: string;
  occurredAt: string;
  /** Exact terminal evidence fields are written only by server-side adapters. */
  brokerConfirmed: true;
  source: "terminal-order-acknowledgement" | "terminal-closed-history";
}

export interface DemoReadinessInput {
  scope: {
    userId: string;
    tradingAccountId: string;
    brokerConnectionId: string;
    externalAccountId: string;
    strategyId: string;
  };
  account: AccountSnapshot;
  bridgeConnected: boolean;
  guideCongruence: DemoReviewResult;
  axiConnectionValidation: DemoReviewResult;
  evidence: DemoQualificationEvidence[];
  evidenceStoreStatus?: "healthy" | "degraded" | "unknown";
  now?: Date;
}

export interface DemoReadiness {
  state: DemoQualificationState;
  reasons: string[];
  demoOrderAllowed: boolean;
  qualificationMonthsRequired: 2;
  qualificationStartedAt?: string;
  qualificationEligibleAt?: string;
  confirmedFillCount: number;
  confirmedClosedPositionCount: number;
  terminalVerified: boolean;
  liveExecutionEnabled: false;
  tradingMode: "DEMO";
}

const FRESH_ACCOUNT_MS = 30_000;

/**
 * Pure fail-closed policy. DEMO authorization requires current broker proof,
 * both independent reviews, and a live bridge. The two-month evidence period
 * determines qualification only; it never changes the permanent LIVE=false
 * result.
 */
export function getReadiness(input: DemoReadinessInput): DemoReadiness {
  const now = input.now ?? new Date();
  const account = input.account;
  const terminalVerified =
    input.bridgeConnected &&
    account.accountEnvironment === "DEMO" &&
    account.accountIdentityVerified === true &&
    account.externalAccountId === input.scope.externalAccountId &&
    account.terminalType !== undefined &&
    account.terminalType !== "UNKNOWN" &&
    account.observedAt !== undefined &&
    isFresh(account.observedAt, now, FRESH_ACCOUNT_MS);
  const reasons: string[] = [];
  if (!terminalVerified) {
    reasons.push("A fresh connected MT4/MT5 terminal must prove this exact DEMO account identity.");
  }
  if (input.guideCongruence !== "passed") {
    reasons.push("Guide/strategy congruence has not been explicitly reviewed and passed.");
  }
  if (input.axiConnectionValidation !== "passed") {
    reasons.push("Axi account connection validation has not been explicitly reviewed and passed.");
  }
  if (input.evidenceStoreStatus === "degraded" || input.evidenceStoreStatus === "unknown") {
    reasons.push("Durable DEMO qualification evidence storage is not confirmed healthy.");
  }

  const matchingEvidence = input.evidence.filter((evidence) =>
    evidence.userId === input.scope.userId &&
    evidence.tradingAccountId === input.scope.tradingAccountId &&
    evidence.brokerConnectionId === input.scope.brokerConnectionId &&
    evidence.externalAccountId === input.scope.externalAccountId &&
    evidence.strategyId === input.scope.strategyId &&
    evidence.brokerConfirmed === true &&
    evidence.terminalType === account.terminalType,
  );
  const fills = uniqueEvidence(
    matchingEvidence.filter((evidence) => evidence.kind === "fill"),
  );
  const closedPositions = uniqueEvidence(
    matchingEvidence.filter((evidence) => evidence.kind === "closed_position"),
  );
  const closedFillPairs = new Set(
    closedPositions.map((evidence) => `${evidence.orderId}:${evidence.positionId}`),
  );
  const confirmedClosedFills = fills.filter(
    (fill) => closedFillPairs.has(`${fill.orderId}:${fill.positionId}`),
  );
  const fillTimes = confirmedClosedFills
    .map((evidence) => Date.parse(evidence.occurredAt))
    .filter(Number.isFinite)
    .sort((left, right) => left - right);
  const startedAt = fillTimes.length ? new Date(fillTimes[0]).toISOString() : undefined;
  const eligibleAt = startedAt ? addCalendarMonths(new Date(startedAt), 2) : undefined;
  const hasTwoMonths =
    eligibleAt !== undefined && now.getTime() >= eligibleAt.getTime();

  let state: DemoQualificationState;
  if (input.evidenceStoreStatus === "degraded") {
    state = "blocked";
  } else if (!terminalVerified) {
    state = "prepared_not_terminal_verified";
  } else if (
    input.guideCongruence !== "passed" ||
    input.axiConnectionValidation !== "passed"
  ) {
    state = "review_required";
  } else if (confirmedClosedFills.length < 2) {
    state = "awaiting_demo_evidence";
  } else if (!hasTwoMonths) {
    state = "qualifying";
    reasons.push("Two full calendar months of broker-confirmed, closed DEMO trades have not elapsed.");
  } else {
    state = "qualified";
  }

  const demoOrderAllowed =
    terminalVerified &&
    input.guideCongruence === "passed" &&
    input.axiConnectionValidation === "passed" &&
    input.evidenceStoreStatus === "healthy";
  if (!demoOrderAllowed && state === "awaiting_demo_evidence") {
    reasons.push("DEMO orders remain closed until terminal and review gates pass.");
  }

  return {
    state,
    reasons,
    demoOrderAllowed,
    qualificationMonthsRequired: 2,
    qualificationStartedAt: startedAt,
    qualificationEligibleAt: eligibleAt?.toISOString(),
    confirmedFillCount: confirmedClosedFills.length,
    confirmedClosedPositionCount: new Set(
      confirmedClosedFills.map((evidence) => evidence.positionId),
    ).size,
    terminalVerified,
    liveExecutionEnabled: false,
    tradingMode: "DEMO",
  };
}

/** Server helper for an order authorizer; LIVE requests can never pass. */
export function authorizeDemoRequest(
  readiness: DemoReadiness,
  request: Pick<DemoBrokerOrderRequest, "requestedMode">,
): boolean {
  return request.requestedMode === "DEMO" && readiness.demoOrderAllowed;
}

export function addCalendarMonths(date: Date, months: number): Date {
  const targetMonth = date.getUTCMonth() + months;
  const result = new Date(date);
  result.setUTCDate(1);
  result.setUTCMonth(targetMonth);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  result.setUTCHours(
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
  return result;
}

function isFresh(timestamp: string, now: Date, maxAgeMs: number): boolean {
  const age = now.getTime() - Date.parse(timestamp);
  return age >= -5_000 && age <= maxAgeMs;
}

function uniqueEvidence(
  values: DemoQualificationEvidence[],
): DemoQualificationEvidence[] {
  const byStableId = new Map<string, DemoQualificationEvidence>();
  for (const value of values) {
    const key =
      value.kind === "fill"
        ? `fill:${value.orderId}:${value.positionId}`
        : `closed_position:${value.evidenceId}:${value.positionId}`;
    if (!byStableId.has(key)) byStableId.set(key, value);
  }
  return [...byStableId.values()];
}