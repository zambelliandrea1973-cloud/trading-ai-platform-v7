import type { Mt4ReadDiagnostics } from "@workspace/api-zod";
import type { Mt4BridgeAdapter } from "./broker/mt4-bridge-adapter";

type Reader = Pick<Mt4BridgeAdapter,
  "getStatus" | "getAccountSnapshot" | "getNativeCandles" | "getVerifiedQuote">;
export type Mt4Mapping = { externalAccountId: string | null };
const fresh = (value: string | undefined, now: number, ttl: number) => {
  const age = now - Date.parse(value ?? "");
  return Number.isFinite(age) && age >= -1000 && age <= ttl;
};

/** No account data is exposed before the owner's unique mapping is verified. */
export async function verifyMt4ReadSource(
  loadMappings: () => Promise<Mt4Mapping[]>, reader: Reader, now = Date.now,
): Promise<Mt4ReadDiagnostics> {
  const report: Mt4ReadDiagnostics = {
    checkedAt: new Date(now()).toISOString(), mapping: "UNAVAILABLE", bridge: "UNKNOWN",
    heartbeatAt: null, account: "NOT_CHECKED", accountObservedAt: null,
    market: "NOT_CHECKED", quoteAt: null, latestCandleAt: null,
    brokerSymbol: null, source: "mt4-terminal",
  };
  // A completed check has its own clock; it must not renew the source evidence.
  const finish = () => {
    const completedAt = now();
    report.checkedAt = new Date(completedAt).toISOString();
    if (report.bridge === "CONNECTED" && !fresh(report.heartbeatAt ?? undefined, completedAt, 30_000)) {
      report.bridge = "UNKNOWN";
    }
    if (report.account === "VERIFIED" && !fresh(report.accountObservedAt ?? undefined, completedAt, 30_000)) {
      report.account = "UNVERIFIED";
    }
    if (report.market === "VERIFIED" &&
      (report.account !== "VERIFIED" || report.bridge !== "CONNECTED" ||
        !fresh(report.quoteAt ?? undefined, completedAt, 10_000) ||
        !fresh(report.latestCandleAt ?? undefined, completedAt, 120_000))) {
      report.market = "UNAVAILABLE";
    }
    return report;
  };
  let mappings;
  try { mappings = await loadMappings(); } catch { return finish(); }
  report.mapping = mappings.length > 1 ? "AMBIGUOUS"
    : mappings.length === 1 && mappings[0].externalAccountId?.trim() ? "LINKED" : "MISSING";
  // Only transport metadata is read without a mapping. Never expose another account.
  try {
    const status = await reader.getStatus();
    report.bridge = status.connected ? "CONNECTED" : status.status === "blocked" ? "BLOCKED" : "UNAVAILABLE";
    report.heartbeatAt = status.lastHeartbeatAt ?? null;
  } catch { report.bridge = "UNAVAILABLE"; }
  if (report.mapping !== "LINKED" || report.bridge !== "CONNECTED") return finish();
  const expected = mappings[0].externalAccountId!.trim();
  report.account = "UNVERIFIED";
  try {
    const matches = (a: Awaited<ReturnType<Reader["getAccountSnapshot"]>>) =>
      a.externalAccountId === expected && a.accountIdentityVerified === true &&
      a.accountEnvironment === "DEMO" && a.terminalType === "MT4" &&
      fresh(a.observedAt, now(), 30_000);
    const before = await reader.getAccountSnapshot();
    if (!matches(before)) return finish();
    report.account = "VERIFIED";
    report.accountObservedAt = before.observedAt!;
    report.market = "UNAVAILABLE";
    // A historical candle alone never establishes a usable current quote.
    const bars = await reader.getNativeCandles({
      accountId: expected, symbol: "US500", timeframe: "M1", count: 20,
    });
    // Historical reads may be slow. Fetch the short-lived quote after them.
    const quote = await reader.getVerifiedQuote(expected, "US500");
    const after = await reader.getAccountSnapshot();
    if (!matches(after) || after.currency !== before.currency) {
      report.account = "UNVERIFIED";
      report.accountObservedAt = null;
      return finish();
    }
    // Terminals may also return the current forming M1 bar. It is not read proof.
    const latest = bars.filter(b => Date.parse(b.timestamp) + 60_000 <= now()).at(-1);
    if (!latest || !fresh(quote.timestamp, now(), 10_000) ||
      quote.accountId !== expected || quote.terminalType !== "MT4" ||
      quote.accountEnvironment !== "DEMO" || quote.symbol !== "US500" ||
      quote.provenance.source !== "mt4-terminal" ||
      !fresh(latest.timestamp, now(), 120_000) ||
      bars.some(b => b.accountId !== expected || b.symbol !== "US500" ||
        b.timeframe !== "M1" || b.brokerSymbol !== quote.brokerSymbol ||
        b.provenance.source !== "mt4-terminal" ||
        !Number.isFinite(Date.parse(b.timestamp)) || Date.parse(b.timestamp) > now() + 1000)) {
      return finish();
    }
    report.accountObservedAt = after.observedAt!;
    report.quoteAt = quote.timestamp;
    report.latestCandleAt = latest.timestamp;
    report.brokerSymbol = latest.brokerSymbol;
    report.market = "VERIFIED";
  } catch {
    // Never return provider errors, URLs, account IDs or credentials.
  }
  return finish();
}
