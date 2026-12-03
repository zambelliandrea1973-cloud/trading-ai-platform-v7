import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Mt5OutboundCommandStatus as GeneratedOutboundCommandStatus } from "@workspace/api-zod";
import type { Mt5OutboundClientIdentity, Mt5OutboundTerminalStatus } from "@workspace/api-zod";

export type OutboundClientIdentity = Mt5OutboundClientIdentity;

export const MAX_OUTBOUND_PATH_LENGTH = 1_536;
export const MAX_OUTBOUND_QUERY_LENGTH = 1_024;
export const MAX_OUTBOUND_RESULT_BYTES = 2 * 1024 * 1024;
export const PAIRING_TTL_MS = 10 * 60 * 1_000;
export const COMMAND_TTL_MS = 15_000;
export const MAX_COMMAND_WAIT_MS = 10_000;
/** Result receipt is transport bookkeeping only; it never extends command validity. */
export const OUTBOUND_RESULT_COLLECTION_TTL_MS = 60_000;
/** Bound background queue starvation, without changing quote freshness or deadlines. */
export const BACKGROUND_READ_PROMOTION_MS = 3_000;

export type OutboundCommandStatus = GeneratedOutboundCommandStatus;

export interface OutboundCommand {
  id: string;
  path: string;
  expiresAt: Date;
  claimToken?: string;
  resultCollectionUntil?: Date;
  executionRemainingMs?: number;
  resultCollectionRemainingMs?: number;
  queueMs?: number;
  claimDatabaseMs?: number;
}

export interface OutboundCommandResult {
  status: OutboundCommandStatus;
  statusCode?: number;
  body?: unknown;
}

export interface OutboundDeviceStatus {
  terminalType?: "MT4" | "MT5";
  terminal?: Mt5OutboundTerminalStatus;
  installation?: import("./bridge-installation").BridgeInstallation;
  deviceId: string;
  status: string;
  pairedAt: Date;
  lastSeenAt: Date | null;
  lastAccountId: string | null;
  displayName?: string | null;
}

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function newDeviceId(): string {
  return randomBytes(16).toString("hex");
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hashOutboundResult(statusCode: number, body: unknown): string {
  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
          .map(([key, nested]) => [key, canonicalize(nested)]),
      );
    }
    return value;
  };
  return createHash("sha256")
    .update(JSON.stringify([statusCode, canonicalize(body)]), "utf8")
    .digest("hex");
}

export function secretMatches(presented: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashSecret(presented), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export function isWhitelistedReadPath(path: unknown): path is string {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.length > MAX_OUTBOUND_PATH_LENGTH ||
    /[\u0000-\u001f\u007f\\]/.test(path) ||
    path.includes("#")
  ) {
    return false;
  }
  const queryIndex = path.indexOf("?");
  const pathname = queryIndex < 0 ? path : path.slice(0, queryIndex);
  const query = queryIndex < 0 ? "" : path.slice(queryIndex + 1);
  if (query.length > MAX_OUTBOUND_QUERY_LENGTH || pathname.startsWith("//")) return false;
  if (pathname.split("/").some((part) => part === "." || part === "..")) return false;
  if (/%(?:2e|2f|5c|0[0-9a-f]|1[0-9a-f])/i.test(path)) return false;
  if (
    !new Set([
      "health",
      "account",
      "positions",
      "history",
      "quotes",
      "quote",
      "symbols",
      "rates",
      "rates/m1",
      "berto/state",
      "andrea10/state",
      "andrea10/preflight",
      "berto/account-history",
      "simulation/inventory",
      "simulation/position-margins",
      "simulation/statistical-data",
      "simulation/market-data",
    ]).has(pathname)
  ) {
    return false;
  }
  try {
    const parsed = new URL(path, "https://mt5-outbound.invalid/");
    return parsed.origin === "https://mt5-outbound.invalid" && parsed.pathname === `/${pathname}`;
  } catch {
    return false;
  }
}

const MT4_READ_PATHS = new Set(["health", "account", "positions", "history", "quotes", "quote", "symbols", "rates"]);

/** MT4 is read-only: plain terminal reads plus the PAPER contract context, never MT5 bot families. */
export function isWhitelistedMt4ReadPath(path: unknown): path is string {
  if (isWhitelistedReadPath(path)) return MT4_READ_PATHS.has(path.split("?")[0]!);
  if (typeof path !== "string" || path.length > MAX_OUTBOUND_PATH_LENGTH ||
      !path.startsWith("demo/order-context?")) return false;
  const query = path.slice("demo/order-context?".length);
  if (!query || query.length > MAX_OUTBOUND_QUERY_LENGTH) return false;
  try {
    const params = new URLSearchParams(query);
    const keys = [...params.keys()].sort();
    return keys.length === 2 && keys[0] === "accountId" && keys[1] === "normalizedSymbol" &&
      params.getAll("accountId").length === 1 && params.getAll("normalizedSymbol").length === 1 &&
      /^[A-Za-z0-9_-]{1,128}$/.test(params.get("accountId") ?? "") &&
      /^[A-Za-z0-9_/-]{1,64}$/.test(params.get("normalizedSymbol") ?? "");
  } catch {
    return false;
  }
}

export function resultPayloadIsBounded(body: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(body), "utf8") <= MAX_OUTBOUND_RESULT_BYTES;
  } catch {
    return false;
  }
}