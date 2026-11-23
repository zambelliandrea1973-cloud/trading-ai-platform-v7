import { Router, type IRouter, type Request, type Response } from "express";
import { getAuth } from "@clerk/express";
import { getTradingAccountContext } from "../lib/broker/account-context";
import { AccountIsolationError } from "../lib/broker/account-isolation";
import { requireOwnedTradingAccount, saveAccountReadStatus, type AccountContext } from "../lib/broker/trading-accounts";
import { createDeviceAdapter } from "../lib/broker/execution-device";
import { getOwnerExecutionAdapter } from "../lib/broker/execution-device";
import { mt5OutboundStore } from "../lib/broker/outbound-postgres-store";
import {
  GetBrokerAccountResponse,
  GetBrokerHistoryResponse,
  GetBrokerPositionsResponse,
  GetBrokerQuotesResponse,
  GetBrokerStatusResponse,
  SubmitMt5HeartbeatBody,
} from "@workspace/api-zod";
import {
  BrokerProtocolError,
  BrokerUnavailableError,
  type BrokerDataEndpoint,
} from "../lib/broker/contract";
import {
  Mt5BridgeAdapter,
  mt5BridgeAdapter,
} from "../lib/broker/mt5-bridge-adapter";
import {
  AxiMcpShadowAdapter,
  axiMcpShadowAdapter,
} from "../lib/broker/axi-mcp-shadow-adapter";

export interface BrokerRouterOptions {
  adapter?: Mt5BridgeAdapter;
  axiMcpAdapter?: AxiMcpShadowAdapter;
  env?: Record<string, string | undefined>;
}

export function createMt5HeartbeatRouter({
  adapter = mt5BridgeAdapter,
  env = process.env,
}: BrokerRouterOptions = {}): IRouter {
  const router: IRouter = Router();

  router.post("/broker/mt5/heartbeat", async (req, res): Promise<void> => {
    const presentedKey = req.header("x-mt5-bridge-key");
    const configuredKey = adapter.getApiKey();
    if (!presentedKey || !configuredKey || !secureCompare(presentedKey, configuredKey)) {
      await adapter.recordSecurityEvent(
        "heartbeat.rejected",
        "Bridge authentication failed; bridge key was rejected.",
      );
      res.status(401).json({ error: "Bridge authentication required." });
      return;
    }
    if (!isAllowedIp(req.ip, env["MT5_BRIDGE_ALLOWED_IPS"])) {
      await adapter.recordSecurityEvent(
        "heartbeat.rejected",
        "Bridge network was not allowlisted.",
      );
      res.status(403).json({ error: "Bridge network is not allowlisted." });
      return;
    }
    const body = SubmitMt5HeartbeatBody.safeParse(req.body);
    if (!body.success) {
      await adapter.recordSecurityEvent(
        "heartbeat.rejected",
        "Bridge heartbeat payload was invalid.",
      );
      res.status(400).json({ error: body.error.message });
      return;
    }

    try {
      await adapter.receiveHeartbeat(body.data);
      res.status(204).send();
    } catch (error: unknown) {
      await adapter.recordSecurityEvent(
        "heartbeat.rejected",
        error instanceof Error ? error.message : "Heartbeat rejected.",
      );
      res.status(error instanceof BrokerProtocolError ? 400 : 503).json({
        error: error instanceof Error ? error.message : "Heartbeat rejected.",
      });
    }
  });

  return router;
}

export function createBrokerRouter(options: BrokerRouterOptions = {}): IRouter {
  const {
  adapter = mt5BridgeAdapter,
  axiMcpAdapter = axiMcpShadowAdapter,
  env = process.env,
  } = options;
  const router: IRouter = Router();
  async function readerFor(req: Request): Promise<Mt5BridgeAdapter> {
    if (options.adapter) return adapter;
    const auth = getAuth(req);
    const identity = auth.sessionClaims?.userId ?? auth.userId;
    const owner = typeof identity === "string" ? identity : undefined;
    if (!owner) throw new BrokerUnavailableError("Authentication required.");
    if (req.path !== "/broker/status" && req.path !== "/broker/quotes") {
      const account = await requireOwnedTradingAccount(getTradingAccountContext(req));
      if (account.mode !== "DEMO" || account.venue !== "MT5" || !account.deviceId) {
        throw new AccountIsolationError("This financial read requires a verified MT5 DEMO account.");
      }
      const device = (await mt5OutboundStore.listDevices(owner))
        .find(d => d.deviceId === account.deviceId && d.status === "paired");
      if (!device) throw new AccountIsolationError("Owned account device unavailable.");
      const scoped = createDeviceAdapter(account.deviceId, account.externalAccountId ?? undefined);
      const native = await scoped.getAccountSnapshot();
      const age = Date.now() - Date.parse(native.observedAt ?? "");
      if (native.accountIdentityVerified !== true || native.accountEnvironment !== "DEMO" ||
        native.terminalType !== "MT5" || native.externalAccountId !== account.externalAccountId ||
        !Number.isFinite(age) || age < -1000 || age > 30_000) {
        throw new AccountIsolationError("Native account identity changed or expired; read rejected.");
      }
      return scoped;
    }
    const paired = (await mt5OutboundStore.listDevices(owner)).filter(device => device.status === "paired");
    if (!paired.length) return adapter; // Existing explicitly configured legacy transport.
    return getOwnerExecutionAdapter(owner);
  }

  async function respondFor<T>(req: Request, res: Response, endpoint: BrokerDataEndpoint,
    read: (reader: Mt5BridgeAdapter) => Promise<T>): Promise<void> {
    let reader: Mt5BridgeAdapter;
    try { reader = await readerFor(req); }
    catch (error) {
      await respondWithBrokerData(res, undefined, undefined, async () => { throw error; });
      return;
    }
    const context: AccountContext | undefined = !options.adapter &&
      endpoint !== "quotes" ? getTradingAccountContext(req) : undefined;
    res.setHeader("Cache-Control", "private, no-store");
    await respondWithBrokerData(res, reader, endpoint, async () => {
      try {
        const result = await read(reader);
        if (context) await saveAccountReadStatus(context, endpoint, "available");
        return result;
      } catch (error) {
        if (context) await saveAccountReadStatus(context, endpoint,
          error instanceof BrokerProtocolError ? "malformed" : "unavailable");
        throw error;
      }
    });
  }

  router.get("/broker/status", async (req, res): Promise<void> => {
    await respondWithBrokerData(res, undefined, undefined, () =>
      readerFor(req).then(reader => reader.getStatus()).then((status) => GetBrokerStatusResponse.parse(status)),
    );
  });

  router.get("/broker/axi-mcp/status", async (_req, res): Promise<void> => {
    try {
      res.json(await axiMcpAdapter.getStatus());
    } catch {
      res.status(500).json({ error: "Unexpected Axi MCP shadow adapter error." });
    }
  });

  router.get("/broker/quotes", async (req, res): Promise<void> => {
    if (
      !(await requireBrokerReadAccess(
        req.ip,
        req.header("x-broker-read-key"),
        res,
        adapter,
        env,
      ))
    ) return;
    const symbols = typeof req.query.symbols === "string"
      ? req.query.symbols.split(",").map((symbol) => symbol.trim()).filter(Boolean)
      : [];
    await respondFor(req, res, "quotes", reader =>
      reader.getQuotes(symbols).then((data) => GetBrokerQuotesResponse.parse(data)),
    );
  });

  router.get("/broker/account", async (_req, res): Promise<void> => {
    if (
      !(await requireBrokerReadAccess(
        _req.ip,
        _req.header("x-broker-read-key"),
        res,
        adapter,
        env,
      ))
    ) return;
    await respondFor(_req, res, "account", reader =>
      reader.getAccountSnapshot().then((data) => GetBrokerAccountResponse.parse(data)),
    );
  });

  router.get("/broker/positions", async (_req, res): Promise<void> => {
    if (
      !(await requireBrokerReadAccess(
        _req.ip,
        _req.header("x-broker-read-key"),
        res,
        adapter,
        env,
      ))
    ) return;
    await respondFor(_req, res, "positions", reader =>
      reader.getPositions().then((data) => GetBrokerPositionsResponse.parse(data)),
    );
  });

  router.get("/broker/history", async (req, res): Promise<void> => {
    if (
      !(await requireBrokerReadAccess(
        req.ip,
        req.header("x-broker-read-key"),
        res,
        adapter,
        env,
      ))
    ) return;
    const from = typeof req.query.from === "string" ? req.query.from : undefined;
    const to = typeof req.query.to === "string" ? req.query.to : undefined;
    await respondFor(req, res, "history", reader =>
      reader.getHistory(from, to).then((data) => GetBrokerHistoryResponse.parse(data)),
    );
  });

  return router;
}

async function respondWithBrokerData(
  res: Response,
  adapter: Mt5BridgeAdapter | undefined,
  endpoint: BrokerDataEndpoint | undefined,
  operation: () => Promise<unknown>,
): Promise<void> {
  try {
    const data = await operation();
    if (adapter && endpoint) await adapter.recordDataReadSuccess(endpoint);
    res.json(data);
  } catch (error) {
    if (error instanceof AccountIsolationError) {
      res.status(403).json({ error: error.message });
      return;
    }
    if (error instanceof BrokerProtocolError) {
      if (adapter && endpoint) await adapter.recordDataReadFailure(endpoint, "malformed");
      res.status(502).json({ error: error.message });
      return;
    }
    if (error instanceof BrokerUnavailableError) {
      if (adapter && endpoint) await adapter.recordDataReadFailure(endpoint, "unavailable");
      res.status(503).json({ error: error.message });
      return;
    }
    if (adapter && endpoint) await adapter.recordDataReadFailure(endpoint, "error");
    res.status(500).json({ error: "Unexpected broker adapter error." });
  }
}

function isAllowedIp(ip: string | undefined, allowlist: string | undefined): boolean {
  return isIpInAllowlist(ip, allowlist);
}

async function requireBrokerReadAccess(
  ip: string | undefined,
  presentedKey: string | undefined,
  res: Response,
  adapter: Mt5BridgeAdapter,
  env: Record<string, string | undefined>,
): Promise<boolean> {
  const key = env["BROKER_READ_API_KEY"];
  if (!key) {
    await adapter.recordSecurityEvent(
      "broker_read.rejected",
      "Broker read access is not configured.",
    );
    res.status(503).json({ error: "Broker read access is not configured." });
    return false;
  }
  if (!presentedKey || !secureCompare(presentedKey, key)) {
    await adapter.recordSecurityEvent(
      "broker_read.rejected",
      "Broker read key was rejected.",
    );
    res.status(401).json({ error: "Broker read authentication required." });
    return false;
  }
  if (!isIpInAllowlist(ip, env["BROKER_READ_ALLOWED_IPS"])) {
    await adapter.recordSecurityEvent(
      "broker_read.rejected",
      "Broker read network was not allowlisted.",
    );
    res.status(403).json({ error: "Broker read network is not allowlisted." });
    return false;
  }
  return true;
}

function isIpInAllowlist(
  ip: string | undefined,
  allowlist: string | undefined,
): boolean {
  const allowed = allowlist
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean) ?? [];
  if (!ip || allowed.length === 0) return false;
  const normalized = ip.replace(/^::ffff:/, "");
  return allowed.some((entry) => entry === ip || entry === normalized);
}

function secureCompare(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let different = 0;
  for (let index = 0; index < left.length; index += 1) {
    different |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return different === 0;
}

export const mt5HeartbeatRouter = createMt5HeartbeatRouter();
export default createBrokerRouter();