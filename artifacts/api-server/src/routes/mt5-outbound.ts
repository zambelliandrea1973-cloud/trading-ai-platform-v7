import { getAuth } from "@clerk/express";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  CreateMt5OutboundPairingResponse,
  CreateMt5OutboundPairingBody,
  EnrollMt5OutboundDeviceBody,
  EnrollMt5OutboundDeviceResponse,
  GetMt5OutboundDeviceStatusResponse,
  PollMt5OutboundCommandsBody,
  PollMt5OutboundCommandsResponse,
  SubmitMt5OutboundCommandResultBody,
  SubmitMt5OutboundCommandResultResponse,
  SelectMt5ExecutionDeviceBody,
  SelectMt5ExecutionDeviceResponse,
  RenameMt5DeviceBody,
  RenameMt5DeviceResponse,
  PublishMt5MarketBroadcastBody,
  PublishMt5MarketBroadcastResponse,
} from "@workspace/api-zod";
import { sharedMarketFeed } from "../lib/shared-market-feed-service";
import {
  Mt5OutboundService,
  OutboundRequestError,
  type Mt5OutboundStore,
} from "../lib/broker/outbound-store";
import { mt5OutboundStore } from "../lib/broker/outbound-postgres-store";
import { createMt5ReadVerificationRouter } from "./mt5-read-verification";
import { assessBridgeInstallation } from "../lib/broker/bridge-installation";
import { renameOwnerDevice, resolveOwnerExecutionDevice, selectOwnerExecutionDevice } from "../lib/broker/execution-device";

export interface Mt5OutboundRouterOptions {
  service?: Mt5OutboundService;
  store?: Mt5OutboundStore;
}

function createService(options: Mt5OutboundRouterOptions): Mt5OutboundService {
  return options.service ?? new Mt5OutboundService(options.store ?? mt5OutboundStore);
}

export function createMt5OutboundRouter(
  options: Mt5OutboundRouterOptions = {},
): IRouter {
  const router: IRouter = Router();
  const service = createService(options);

  router.use(createMt5ReadVerificationRouter({ devices: options.store }));

  router.post("/broker/mt5/outbound/pairing", async (req, res): Promise<void> => {
    const userId = authenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    const parsed = CreateMt5OutboundPairingBody.strict().safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "PC name must contain 1–60 characters." });
      return;
    }
    try {
      const pairing = await service.createPairing(userId, parsed.data.displayName);
      res.status(201).json(CreateMt5OutboundPairingResponse.parse({
        pairingCode: pairing.pairingCode,
        expiresAt: pairing.expiresAt.toISOString(),
      }));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get("/broker/mt5/outbound/device-status", async (req, res): Promise<void> => {
    const userId = authenticatedUserId(req);
    if (!userId) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    try {
      const devices = await service.listDevices(userId);
      res.json(GetMt5OutboundDeviceStatusResponse.parse({
        selectedDeviceId: options.store || options.service ? null
          : (await resolveOwnerExecutionDevice(userId))?.deviceId ?? null,
        devices: devices.map((device) => ({
          ...device,
          installation: device.installation ?? assessBridgeInstallation(undefined),
          pairedAt: device.pairedAt.toISOString(),
          lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
        })),
      }));
    } catch {
      res.status(503).json({ error: "Outbound device status is unavailable." });
    }
  });

  router.put("/broker/mt5/outbound/execution-device", async (req, res) => {
    const owner = authenticatedUserId(req);
    if (!owner) { res.status(401).json({ error: "Authentication required." }); return; }
    const parsed = SelectMt5ExecutionDeviceBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Invalid device selection." }); return; }
    try {
      res.json(SelectMt5ExecutionDeviceResponse.parse(
        await selectOwnerExecutionDevice(owner, parsed.data.deviceId),
      ));
    } catch (error) {
      req.log.warn({ err: error }, "Manual MT5 PC selection refused safely");
      res.status(409).json({ error: error instanceof Error ? error.message : "PC selection unavailable." });
    }
  });

  router.put("/broker/mt5/outbound/device-name", async (req, res) => {
    const owner = authenticatedUserId(req);
    if (!owner) { res.status(401).json({ error: "Authentication required." }); return; }
    const parsed = RenameMt5DeviceBody.safeParse(req.body);
    if (!parsed.success || !parsed.data.displayName.trim()) {
      res.status(400).json({ error: "Invalid device name." }); return;
    }
    try {
      const saved = await renameOwnerDevice(owner, parsed.data.deviceId, parsed.data.displayName);
      if (!saved) { res.status(404).json({ error: "Owned device not found." }); return; }
      res.json(RenameMt5DeviceResponse.parse(saved));
    } catch {
      res.status(503).json({ error: "Device name unavailable." });
    }
  });
  return router;
}

export function createMt5OutboundMachineRouter(
  options: Mt5OutboundRouterOptions = {},
): IRouter {
  const router: IRouter = Router();
  const service = createService(options);

  router.post("/broker/mt5/outbound/enroll", async (req, res): Promise<void> => {
    const parsed = EnrollMt5OutboundDeviceBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enrollment request is invalid." });
      return;
    }
    try {
      const device = await service.enroll(parsed.data.pairingCode);
      res.status(201).json(EnrollMt5OutboundDeviceResponse.parse(device));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/broker/mt5/outbound/market-feed", async (req, res): Promise<void> => {
    const parsed = PublishMt5MarketBroadcastBody.strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Market broadcast request is invalid." });
      return;
    }
    try {
      await service.authenticateDevice(parsed.data.deviceId, req.header("x-mt5-device-token"));
      const result = await sharedMarketFeed.exchangeBroadcast(parsed.data.deviceId, parsed.data.samples);
      res.json(PublishMt5MarketBroadcastResponse.parse(result));
    } catch (error) {
      res.status(error instanceof OutboundRequestError ? error.statusCode : 503)
        .json({ error: "Selected Axi broadcast source is unavailable or unauthorized." });
    }
  });

  router.post("/broker/mt5/outbound/poll", async (req, res): Promise<void> => {
    const parsed = PollMt5OutboundCommandsBody.strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Poll request is invalid." });
      return;
    }
    try {
      await service.authenticateDevice(
        parsed.data.deviceId,
        req.header("x-mt5-device-token"),
      );
      const identity = parsed.data.clientIdentity;
      if (identity && !Number.isSafeInteger(identity.bridgeProtocol)) {
        res.status(400).json({ error: "Poll request is invalid." });
        return;
      }
      const leaseCapable = identity?.bridgeProtocol === 2 &&
        identity.bridgeCapabilities.includes("outbound-lease-v2");
      const result = await service.poll(parsed.data.deviceId, identity, leaseCapable);
      res.json(PollMt5OutboundCommandsResponse.parse({
        commands: result.commands.map((command) => ({
          ...command,
          expiresAt: command.expiresAt.toISOString(),
          resultCollectionUntil: command.resultCollectionUntil!.toISOString(),
        })),
      }));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/broker/mt5/outbound/result", async (req, res): Promise<void> => {
    const parsed = SubmitMt5OutboundCommandResultBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Result request is invalid." });
      return;
    }
    if (parsed.data.body === undefined) {
      res.status(400).json({ error: "Result body is required." });
      return;
    }
    try {
      await service.authenticateDevice(
        parsed.data.deviceId,
        req.header("x-mt5-device-token"),
      );
      const acknowledgment = await service.acceptResult({
        ...parsed.data,
        body: parsed.data.body,
      });
      res.json(SubmitMt5OutboundCommandResultResponse.parse({
        accepted: true,
        ...acknowledgment,
      }));
    } catch (error) {
      sendError(res, error);
    }
  });

  return router;
}

function authenticatedUserId(req: Request): string | undefined {
  const auth = getAuth(req);
  const userId = auth?.sessionClaims?.userId || auth?.userId;
  return typeof userId === "string" ? userId : undefined;
}

function sendError(
  res: Response,
  error: unknown,
): void {
  if (error instanceof OutboundRequestError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  res.status(503).json({ error: "Outbound MT5 operation is unavailable." });
}

export const mt5OutboundRouter = createMt5OutboundRouter();
export const mt5OutboundMachineRouter = createMt5OutboundMachineRouter();
export default mt5OutboundRouter;