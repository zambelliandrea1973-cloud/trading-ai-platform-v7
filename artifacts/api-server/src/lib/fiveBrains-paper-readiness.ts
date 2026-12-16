import type { FeedSnapshot } from "./fiveBrainsFeeds";

/** PAPER may omit macro-calendar and fundamental sources while they recover.
 * Quotes, technical/statistical history, account binding and invalid news stay required. */
export function fiveBrainsPaperReadiness(feeds: FeedSnapshot) {
  const coreReady = !!feeds.market &&
    (["technical", "statistical", "account"] as const)
      .every(name => feeds.evidence[name]?.health === "OK");
  const newsPending = feeds.evidence.news?.health === "UNAVAILABLE";
  const macroCalendarPending = feeds.evidence.macroCalendar?.health !== "OK";
  const fundamentalPending = feeds.evidence.fundamentals?.health !== "OK";
  const macroNewsPending = macroCalendarPending || newsPending;
  const excludedBrains = [
    ...(macroNewsPending ? ["macroNews"] : []),
    ...(fundamentalPending ? ["fundamental"] : []),
  ];
  const invalidNews = feeds.evidence.news?.health !== "OK" && !newsPending;
  return {
    ready: coreReady && !invalidNews,
    newsPending,
    macroCalendarPending,
    macroNewsPending,
    fundamentalPending,
    optionalFeedsPending: macroCalendarPending || fundamentalPending || newsPending,
    excludedBrains,
  };
}
