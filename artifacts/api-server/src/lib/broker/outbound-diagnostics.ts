import { GetMt5ReadVerificationResponse, type Mt5OutboundTerminalStatus } from "@workspace/api-zod";

const PROOF_TTL_MS = 90_000;
export function freshProof(at: Date | null | undefined, now: number): boolean {
  return !!at && Number.isFinite(at.getTime()) && at.getTime() <= now
    && now - at.getTime() <= PROOF_TTL_MS;
}

/** Read evidence is never renewed by process identity or device polling. */
export function assessOutboundTerminal(
  health: { statusCode: number | null; completedAt: Date | null; body?: unknown } | undefined,
  reportValue: unknown,
  now = Date.now(),
): Mt5OutboundTerminalStatus {
  const parsed = GetMt5ReadVerificationResponse.safeParse({ report: reportValue ?? null });
  const report = parsed.success ? parsed.data.report : null;
  const reportAt = report ? new Date(report.checkedAt) : null;
  const healthBody = health?.body && typeof health.body === "object" && !Array.isArray(health.body)
    ? health.body as Record<string, unknown> : {};
  const failure = healthBody.terminalState === "DEMO_UNVERIFIED" || health?.statusCode === 403
    ? "DEMO_UNVERIFIED" : "UNREACHABLE";
  // A newer health failure supersedes a previous successful verification.
  if (report && freshProof(reportAt, now)
    && (!health?.completedAt || reportAt!.getTime() >= health.completedAt.getTime())) {
    return {
      status: report.accountVerified
        ? report.candlesVerified && report.clockAligned ? "READS_AVAILABLE" : "DEMO_VERIFIED"
        : report.reason === "health_unavailable"
          ? health && freshProof(health.completedAt, now) ? failure : "UNREACHABLE" : "DEMO_UNVERIFIED",
      checkedAt: reportAt!,
    };
  }
  if (!health || !freshProof(health.completedAt, now)) return { status: "UNKNOWN" };
  return {
    status: health.statusCode === 200 ? "DEMO_VERIFIED"
      : health.statusCode === 403 || health.statusCode === 503 ? failure : "UNKNOWN",
    checkedAt: health.completedAt!,
  };
}
