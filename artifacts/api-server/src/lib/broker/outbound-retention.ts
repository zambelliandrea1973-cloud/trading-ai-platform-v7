import { logger } from "../logger";
import { mt5OutboundStore } from "./outbound-postgres-store";

const INTERVAL_MS = 60_000;
const BACKLOG_INTERVAL_MS = 1_000;
const BATCH_SIZE = 100;

/** Small sequential batches, with a pause between them even during backlog. */
export function startOutboundRetention(): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const schedule = (delay = INTERVAL_MS) => {
    timer = setTimeout(async () => {
      let nextDelay = INTERVAL_MS;
      try {
        const deleted = await mt5OutboundStore.cleanupRetainedCommands(new Date(), BATCH_SIZE);
        if (deleted === BATCH_SIZE) nextDelay = BACKLOG_INTERVAL_MS;
        if (deleted > 0) logger.info({ event: "mt5_outbound_retention", deleted },
          "Old MT5 requests removed in background");
      } catch (err) {
        logger.warn({ err, event: "mt5_outbound_retention_deferred" },
          "MT5 request cleanup deferred until the next scheduled batch");
      } finally {
        if (!stopped) schedule(nextDelay);
      }
    }, delay);
    timer.unref();
  };
  schedule();
  return () => { stopped = true; clearTimeout(timer); };
}
