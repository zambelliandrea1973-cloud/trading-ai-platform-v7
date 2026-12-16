import { ProviderFetchError, type ProviderSelection } from "./fiveBrainsFeedProviders";
import type { FundamentalInput } from "./fundamentalBrain";

export const INDEX_REPORT_RSS = "https://insight.factset.com/rss.xml";
export const INDEX_REPORT_MAX_AGE_MS = 8 * 24 * 60 * 60_000;
const SUPPORTED = /^(?:US500|USA500|SPX|SPX500|SP500|SPY)$/i;

export function supportsPublicIndexFundamentals(symbol: string): boolean {
  return SUPPORTED.test(symbol.trim());
}

export function publicIndexProvider(): ProviderSelection {
  return {
    providerId: "factset-public-sp500-report", displayName: "FactSet — public S&P 500 Earnings Insight",
    kind: "fundamentals", mode: "public", configured: true,
    authenticationConfigured: false, sourceUrl: INDEX_REPORT_RSS,
    detail: "Public weekly S&P 500 aggregate forecasts, not company accounts. Publisher timestamps and reported ratios are preserved; no subscription or synthetic EPS.",
  };
}

function plainText(body: string): string {
  return body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'")
    .replace(/\s+/g, " ").trim();
}

/** Use the index's reported forward P/E directly: deriving EPS from a CFD quote would invent an EPS basis. */
export function parseIndexReport(body: string, publicationAt: string, sourceUrl: string, now: number) {
  const time = Date.parse(publicationAt);
  if (!Number.isFinite(time) || time > now || now - time > INDEX_REPORT_MAX_AGE_MS) {
    throw new ProviderFetchError("The public S&P 500 report is missing, future-dated or older than its weekly publication policy.");
  }
  const text = plainText(body);
  const forward = /forward 12.month P\/E ratio (?:for the S&P 500 )?is ([\d.]+)/i.exec(text);
  const average = /forward 12.month P\/E ratio.{0,400}?5.year average \(([\d.]+)\)/i.exec(text);
  const annual = /(?:For CY (\d{4}), analysts are (?:predicting|projecting)[^.!]{0,120}?earnings growth of (-?[\d.]+)%|estimated \(year.over.year\) earnings growth rate for CY (\d{4}) is (-?[\d.]+)%)/i.exec(text);
  const revenue = /(?:S&P 500 is expected to report \(year.over.year\) revenue growth of (-?[\d.]+)%|estimated \(year.over.year\) revenue growth rate for CY (\d{4}) is (-?[\d.]+)%)/i.exec(text);
  // Once reporting starts, FactSet publishes a blended actual/estimate figure
  // instead of the preview's expected growth. Require that exact current-period
  // wording; never pick last week's comparator or a conditional future result.
  const blendedRevenue = /\bthe blended revenue growth rate for the (first|second|third|fourth) quarter is (-?\d+(?:\.\d+)?)% today\b/i.exec(text);
  const forecastYear = Number(annual?.[1] ?? annual?.[3]);
  const annualGrowth = Number(annual?.[2] ?? annual?.[4]);
  const revenueGrowth = Number(blendedRevenue?.[2] ?? revenue?.[1] ?? revenue?.[3]);
  const revenueYear = revenue?.[2] ? Number(revenue[2]) : null;
  const year = new Date(time).getUTCFullYear();
  if (!text.includes("S&P 500") || !annual || (!revenue && !blendedRevenue)
    || !Number.isInteger(forecastYear) || forecastYear < year || forecastYear > year + 1
    || (revenueYear !== null && revenueYear !== forecastYear)) {
    throw new ProviderFetchError("Public index report does not expose unambiguous annual earnings and revenue forecasts.", "INVALID");
  }
  const reportedForwardPe = forward ? Number(forward[1]) : null;
  if (reportedForwardPe !== null && (!Number.isFinite(reportedForwardPe) || reportedForwardPe <= 0 || reportedForwardPe > 200)
    || !Number.isFinite(annualGrowth) || annualGrowth < -100 || annualGrowth > 500
    || !Number.isFinite(revenueGrowth) || revenueGrowth < -100 || revenueGrowth > 500) {
    throw new ProviderFetchError("Public index report contains invalid aggregate metrics.", "INVALID");
  }
  const metrics: Omit<FundamentalInput, "price"> = {
    indexContext: {
      underlying: "S&P 500",
      ...(reportedForwardPe !== null ? { reportedForwardPe } : {}),
      ...(average && Number(average[1]) > 0 ? { forwardPeFiveYearAverage: Number(average[1]) } : {}),
      forecastYear,
      revenueForecastPeriod: blendedRevenue || revenue?.[1] ? "QUARTERLY" : "ANNUAL",
      basis: "PUBLIC_INDEX_AGGREGATE_FORECAST",
    },
    expectedEpsGrowthPct: annualGrowth, revenueGrowthPct: revenueGrowth,
  };
  const revenueDescription = blendedRevenue
    ? `${blendedRevenue[1]}-quarter blended revenue growth (reported actuals and estimates, not a final result)`
    : revenue?.[1] ? "quarterly revenue forecast" : `CY ${revenueYear} annual revenue forecast`;
  return {
    observedAt: new Date(time).toISOString(), sourceUrl, metrics,
    detail: `Public S&P 500 report published ${new Date(time).toISOString()}; CY ${forecastYear} annual earnings forecast and ${revenueDescription}. ${
      reportedForwardPe !== null ? "Forward P/E is the publisher's reported ratio, not a live CFD-derived EPS."
        : "Forward P/E was not reported and remains unavailable."
    } Company margins, ROE and debt are unavailable.`,
  };
}

async function document(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(7_000),
      headers: { Accept: "application/rss+xml, text/xml, text/html", "User-Agent": "TradingAI-PublicResearch/1.0" } });
  } catch {
    throw new ProviderFetchError("Public index publisher is unreachable; no alternate or fabricated report is substituted.");
  }
  if (!response.ok) throw new ProviderFetchError(`Public index publisher returned HTTP ${response.status}.`);
  const reader = response.body?.getReader();
  if (!reader) throw new ProviderFetchError("Public index publisher returned no document.", "INVALID");
  let bytes = 0;
  const decoder = new TextDecoder();
  let result = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 1_000_000) throw new ProviderFetchError("Public index document exceeds its bounded size.", "INVALID");
      result += decoder.decode(chunk.value, { stream: true });
    }
    return result + decoder.decode();
  } finally { await reader.cancel().catch(() => {}); }
}

let cachedReport: { at: number; report: ReturnType<typeof parseIndexReport> } | undefined;
let pendingReport: Promise<ReturnType<typeof parseIndexReport>> | undefined;

export async function fetchPublicIndexFundamentals(symbol: string, now: number) {
  if (!supportsPublicIndexFundamentals(symbol)) {
    throw new ProviderFetchError("The S&P 500 public report is not evidence for this instrument.", "INVALID");
  }
  if (cachedReport && now >= cachedReport.at && now - cachedReport.at < 60 * 60_000
    && now - Date.parse(cachedReport.report.observedAt) <= INDEX_REPORT_MAX_AGE_MS) {
    return { symbol, ...cachedReport.report };
  }
  if (!pendingReport) {
    pendingReport = readLatestReport(now).then(report => {
      cachedReport = { at: now, report };
      return report;
    }).finally(() => { pendingReport = undefined; });
  }
  const report = await pendingReport;
  const published = Date.parse(report.observedAt);
  if (published > now || now - published > INDEX_REPORT_MAX_AGE_MS) {
    throw new ProviderFetchError("Public report does not belong to the requested decision time.", "INVALID");
  }
  return { symbol, ...report };
}

async function readLatestReport(now: number) {
  const rss = await document(INDEX_REPORT_RSS);
  const items = [...rss.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map(match => {
    const url = /<link>([\s\S]*?)<\/link>/i.exec(match[1]!)?.[1]?.trim();
    const published = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(match[1]!)?.[1]?.trim();
    if (!url || !published) return null;
    try {
      const parsed = new URL(url);
      const approvedPath = /^\/sp-500-earnings-season-(?:preview|update)-[a-z0-9-]+$/.test(parsed.pathname)
        || /^\/sp-500-cy-20\d{2}-earnings-(?:preview|update)-[a-z0-9.-]+$/.test(parsed.pathname);
      if (parsed.origin !== "https://insight.factset.com" || parsed.search || parsed.hash || !approvedPath) return null;
      const at = Date.parse(published);
      if (!Number.isFinite(at) || at > now || now - at > INDEX_REPORT_MAX_AGE_MS) return null;
      return { url, published, at };
    } catch { return null; }
  }).filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.at - a.at);
  if (!items.length) throw new ProviderFetchError("No fresh public S&P 500 report appears in the publisher RSS feed.");
  const latest = items[0]!;
  return parseIndexReport(await document(latest.url), latest.published, latest.url, now);
}
