import type { OutboundCommand } from "./outbound-contract";
import type { Mt5OutboundStore } from "./outbound-store";

export interface PendingOutboundRead {
  command: Promise<OutboundCommand>;
  result: Promise<unknown>;
  deadline: number;
}

// Adapters are short-lived; share the pool by their underlying store instead.
// This is process-local, not a completed-response cache or a distributed lock.
const pools = new WeakMap<Mt5OutboundStore, Map<string, PendingOutboundRead>>();

/**
 * Share identical reads only BEFORE dispatch to the PC. A caller arriving after
 * dispatch needs a new sample, especially for account/position reconciliation.
 * Never call this for an execution command.
 */
export async function coalesceQueuedRead(
  store: Mt5OutboundStore,
  key: string,
  now: () => Date,
  start: () => PendingOutboundRead,
): Promise<unknown> {
  let pool = pools.get(store);
  if (!pool) {
    pool = new Map();
    pools.set(store, pool);
  }
  for (;;) {
    const pending = pool.get(key);
    if (pending) {
      const command = await pending.command;
      const state = await store.getCommand(command.id);
      // Another caller may have installed the next queued sample while the
      // database lookup was pending. Recheck rather than enqueueing duplicates.
      if (pool.get(key) !== pending) continue;
      if (state?.status === "queued" &&
        now().getTime() < Math.min(pending.deadline, command.expiresAt.getTime())) {
        // Keep the original deadline and original timestamps. Each caller owns
        // its JSON result so downstream mutations cannot affect another bot.
        return structuredClone(await pending.result);
      }
      pool.delete(key);
    }
    const next = start();
    pool.set(key, next);
    try {
      return structuredClone(await next.result);
    } finally {
      // Completion of an older dispatched read must not remove its successor.
      if (pool.get(key) === next) pool.delete(key);
    }
  }
}
