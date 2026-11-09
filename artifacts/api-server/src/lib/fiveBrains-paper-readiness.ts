import type { FeedSnapshot } from "./fiveBrainsFeeds";

/** PAPER-only permission to start without news, never without price, calendar,
 * fundamental/statistical inputs or verified account. Invalid news still blocks. */
export function fiveBrainsPaperReadiness(feeds: FeedSnapshot) {
  const coreReady = !!feeds.market &&
    (["technical", "macroCalendar", "fundamentals", "statistical", "account"] as const)
      .every(name => feeds.evidence[name]?.health === "OK");
  const newsPending = feeds.evidence.news?.health === "UNAVAILABLE";
  return { ready: coreReady && (feeds.evidence.news?.health === "OK" || newsPending), newsPending };
}
