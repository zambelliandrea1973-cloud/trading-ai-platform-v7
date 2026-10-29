import { BrokerUnavailableError } from "./broker/contract";
import { OutboundReadTimeoutError } from "./broker/outbound-store";

const NATIVE_READS = new Set(["health", "account", "symbols", "rates", "berto/state"]);

export function bertoReadFailureEndpoint(error: unknown): string | undefined {
  let cause = error;
  while (cause instanceof BrokerUnavailableError && cause.cause !== undefined) cause = cause.cause;
  return cause instanceof OutboundReadTimeoutError && NATIVE_READS.has(cause.endpoint)
    ? cause.endpoint : undefined;
}

/** Two bounded quick retries of failed reads, then the normal reconnect delay. */
export function bertoReadRecovery(error: unknown, previousAttempts: unknown) {
  let cause = error;
  while (cause instanceof BrokerUnavailableError && cause.cause !== undefined) {
    cause = cause.cause;
  }
  if (!(cause instanceof OutboundReadTimeoutError) || !NATIVE_READS.has(cause.endpoint)) {
    return { attempts: 0, quick: false };
  }
  const previous = typeof previousAttempts === "number" && Number.isInteger(previousAttempts) &&
    previousAttempts >= 0 ? previousAttempts : 0;
  const attempts = Math.min(previous + 1, 3);
  return { attempts, quick: attempts <= 2 };
}
