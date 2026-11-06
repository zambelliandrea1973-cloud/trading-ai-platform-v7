import { BrokerProtocolError, BrokerUnavailableError } from "./contract";
import { OutboundReadTimeoutError } from "./outbound-store";

/** Public allowlist: never derive diagnostics from bridge text or payload fields. */
export const MT5_HEALTH_MESSAGES = {
  READ_TIMEOUT: "MT5 health verification timed out.",
  CLOCK_SKEW: "MT5 heartbeat is too far in the future.",
  HEARTBEAT_STALE: "MT5 heartbeat proof is stale.",
  PROTOCOL_INVALID: "MT5 health protocol is invalid.",
  HEALTH_UNAVAILABLE: "MT5 health verification is unavailable.",
} as const;
export type Mt5HealthDiagnostic = keyof typeof MT5_HEALTH_MESSAGES;

export function allowedMt5HealthDiagnostic(value: unknown): Mt5HealthDiagnostic | null {
  return typeof value === "string" && Object.hasOwn(MT5_HEALTH_MESSAGES, value)
    ? value as Mt5HealthDiagnostic : null;
}

export class Mt5ClockSkewError extends BrokerProtocolError {
  constructor() { super(MT5_HEALTH_MESSAGES.CLOCK_SKEW); }
}

/** The cause stays server-side, for existing bounded read recovery only. */
export class Mt5HealthError extends BrokerUnavailableError {
  constructor(readonly diagnostic: Mt5HealthDiagnostic, cause?: unknown) {
    super(MT5_HEALTH_MESSAGES[diagnostic], cause);
    this.name = "Mt5HealthError";
  }
}

export function classifyMt5HealthFailure(error: unknown): Mt5HealthError {
  if (error instanceof Mt5HealthError) return error;
  let cause = error;
  while (cause instanceof BrokerUnavailableError && cause.cause !== undefined) cause = cause.cause;
  const diagnostic = cause instanceof OutboundReadTimeoutError
    || (cause instanceof Error && cause.name === "TimeoutError") ? "READ_TIMEOUT"
    : cause instanceof Mt5ClockSkewError ? "CLOCK_SKEW"
    : cause instanceof BrokerProtocolError ? "PROTOCOL_INVALID" : "HEALTH_UNAVAILABLE";
  return new Mt5HealthError(diagnostic, error);
}
