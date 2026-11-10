export type Andrea10Intent = {
  action: "place" | "close" | "protect"; requestId: string; accountId: string; brokerSymbol: string;
  expiresAt: string; side: "BUY" | "SELL"; entry: number; stop: number; target: number;
  volume: number; commissionPerLot: number; slippagePoints: number; positionId?: string;
  riskLimits?: { riskPerTradePct: number; dailyLossPct: number; openExposurePct: number; positionCount: number };
};
export const encodeIntent = (intent: Andrea10Intent) => Buffer.from(JSON.stringify(intent)).toString("base64url");
export function isAndrea10CommandPath(path: unknown): path is string {
  if (typeof path !== "string" || !/^andrea10\/execute\?intent=[A-Za-z0-9_-]{1,1800}$/.test(path)) return false;
  try {
    const body = JSON.parse(Buffer.from(path.split("=")[1]!, "base64url").toString());
    return ["place", "close", "protect"].includes(body.action) && /^[a-f0-9]{64}$/.test(body.requestId) &&
      /^\d{1,20}$/.test(body.accountId) && ["US500", "USTECH"].includes(body.brokerSymbol) &&
      Number.isFinite(Date.parse(body.expiresAt));
  } catch { return false; }
}
