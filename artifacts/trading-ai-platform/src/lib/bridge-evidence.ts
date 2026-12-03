/** Receipt/poll time must never renew the original evidence clock. */
export function isBridgeEvidenceFresh(at: string | null | undefined, now: number, ttl: number): boolean {
  const age = now - Date.parse(at ?? "");
  return Number.isFinite(age) && age >= 0 && age <= ttl;
}

export function nativeReadEvidence(
  report: { deviceId: string; checkedAt: string; accountVerified: boolean;
    candlesVerified: boolean; clockAligned?: boolean } | null | undefined,
  selectedDeviceId: string | null | undefined, now: number,
  terminal?: { status: string; checkedAt?: string | null },
) {
  const newerFailure = !!report && !!terminal?.checkedAt &&
    ["UNREACHABLE", "DEMO_UNVERIFIED"].includes(terminal.status) &&
    Date.parse(terminal.checkedAt) > Date.parse(report.checkedAt);
  const current = !!report && !newerFailure && report.deviceId === selectedDeviceId &&
    isBridgeEvidenceFresh(report.checkedAt, now, 90_000);
  return {
    current,
    account: current && !!report?.accountVerified,
    candles: current && !!report?.candlesVerified && report?.clockAligned === true,
  };
}

export function mt4NativeReadEvidence(
  diagnostics: {
    checkedAt: string;
    bridge: string;
    account: string;
    market: string;
    quoteAt: string | null;
    latestCandleAt: string | null;
  } | null | undefined,
  now: number,
) {
  const current = !!diagnostics && isBridgeEvidenceFresh(diagnostics.checkedAt, now, 30_000);
  const quoteCurrent = current && isBridgeEvidenceFresh(diagnostics?.quoteAt, now, 10_000);
  const account = current ? diagnostics?.account ?? "NOT_CHECKED" : "NOT_CHECKED";
  const market = !current ? "NOT_CHECKED"
    : diagnostics?.market === "VERIFIED" && !quoteCurrent ? "NOT_CHECKED"
      : diagnostics?.market ?? "NOT_CHECKED";
  const candles = market === "VERIFIED" && isBridgeEvidenceFresh(diagnostics?.latestCandleAt, now, 120_000);

  return {
    current,
    quoteCurrent,
    bridge: current ? diagnostics?.bridge ?? "UNKNOWN" : "UNKNOWN",
    account,
    market,
    candles,
  };
}
