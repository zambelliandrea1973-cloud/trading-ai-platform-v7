/** Closed, authenticated outbound family; never a generic remote execution API. */
export type BertoCommand = {
  strategyId?: import("../berto-profiles").BertoProfileId;
  action: "place" | "protect" | "close" | "cancel";
  requestId: string;
  accountId: string;
  brokerSymbol: string;
  settingsHash: string;
  expiresAt: string;
  side?: "buy" | "sell";
  volume?: number;
  entry?: number;
  stopLoss?: number;
  takeProfit?: number | null;
  riskBudget?: number;
  ticket?: string;
  sessionExitAt?: string;
};

export function encodeBertoCommand(command: BertoCommand): string {
  const path = `berto/execute?intent=${Buffer.from(JSON.stringify(command)).toString("base64url")}`;
  if (!isBertoCommandPath(path)) throw new Error("Invalid BERTO DEMO command.");
  return path;
}

export function isBertoCommandPath(path: unknown): path is string {
  if (typeof path !== "string" || !/^berto\/execute\?intent=[A-Za-z0-9_-]{1,4096}$/.test(path)) return false;
  try {
    const body = JSON.parse(Buffer.from(path.split("=")[1]!, "base64url").toString("utf8"));
    const allowed = ["strategyId", "action", "requestId", "accountId", "brokerSymbol", "settingsHash", "expiresAt",
      "side", "volume", "entry", "stopLoss", "takeProfit", "riskBudget", "ticket", "sessionExitAt"];
    return body && typeof body === "object" && !Array.isArray(body) &&
      Object.keys(body).every(key => allowed.includes(key)) &&
      (body.strategyId === undefined || body.strategyId === "BERTO_VARIANT_2" ||
        body.strategyId === "BERTO_DAX_0910_DEMO") &&
      ["place", "protect", "close", "cancel"].includes(body.action) &&
      /^[a-f0-9]{64}$/.test(body.requestId) && /^[a-f0-9]{64}$/.test(body.settingsHash) &&
      typeof body.accountId === "string" && /^\d{1,20}$/.test(body.accountId) &&
      typeof body.brokerSymbol === "string" && /^[A-Za-z0-9_.#+-]{1,64}$/.test(body.brokerSymbol) &&
      typeof body.expiresAt === "string" && Number.isFinite(Date.parse(body.expiresAt));
  } catch { return false; }
}
