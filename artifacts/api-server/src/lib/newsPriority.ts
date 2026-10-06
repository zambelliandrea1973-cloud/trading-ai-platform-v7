import type { NewsItem } from "../routes/trading";

export function newsEdition(item: Pick<NewsItem, "title">): "FLASH" | "PREVIEW" | "REPORT" {
  if (/\b(?:anteprim[ae]|preview|ahead of|in vista di)\b/i.test(item.title)) return "PREVIEW";
  return /\b(?:flash|breaking|just in|ultimo minuto|ultima ora|ultim['’]ora)\b/i.test(item.title) ? "FLASH" : "REPORT";
}

/** Priority never changes publication time or turns an unverified report into evidence. */
export function compareNewsPriority(a: NewsItem, b: NewsItem, now: number): number {
  const rank = (item: NewsItem) => {
    const age = now - Date.parse(item.publishedAt);
    return age >= 0 && age <= 60 * 60_000
      && (item.agencyOriginalVerified === true || (["confirmed", "duplicate"].includes(item.verification?.status)
        && item.verification.sourceCount >= 2))
      && (newsEdition(item) !== "REPORT" || item.agencyOriginalVerified === true) ? 1 : 0;
  };
  return rank(b) - rank(a) || Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
}
