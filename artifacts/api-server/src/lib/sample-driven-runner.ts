import { SHARED_FEED_WAIT } from "./shared-market-feed-contract";

/**
 * Coalesce wakes, not broadcasts. A sample arriving while discovery/evaluation
 * is running must cause another pass after it, without overlapping that work.
 */
export function createSampleDrivenRunner(run: () => Promise<void>, onError: (error: unknown) => void) {
  let running = false, pending = false;
  return async function wake() {
    pending = true;
    if (running) return;
    running = true;
    try {
      do {
        pending = false;
        try { await run(); }
        catch (error) { onError(error); }
      } while (pending);
    } finally { running = false; }
  };
}

/** A missing broadcast needs a new sample, not a terminal retry cooldown. */
export function paperConsumerRetryAt(message: string, now: number): Date | null {
  return message.startsWith(SHARED_FEED_WAIT) ? null : new Date(now + 15000);
}
