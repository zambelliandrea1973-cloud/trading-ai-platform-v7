import { getAuth } from "@clerk/express";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  CreateMt5OutboundPairingResponse,
  EnrollMt5OutboundDeviceBody,
  EnrollMt5OutboundDeviceResponse,
  GetMt5OutboundDeviceStatusResponse,
  PollMt5OutboundCommandsBody,
  PollMt5OutboundCommandsResponse,
  SubmitMt5OutboundCommandResultBody,
  SubmitMt5OutboundCommandResultResponse,
} from "@workspace/api-zod";
import {
  Mt5OutboundService,
  OutboundRequestError,
  type Mt5OutboundStore,
} from "../lib/broker/outbound-store";
import { mt5OutboundStore } from "../lib/broker/outbound-postgres-store";
import { createMt5ReadVerificationRouter } from "./mt5-read-verification";
import { assessBridgeInstallation } from "../lib/broker/bridge-installation";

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
    if (req.body != null && (
      typeof req.body !== "object" ||
      Array.isArray(req.body) ||
      Object.keys(req.body).length !== 0
    )) {
      res.status(400).json({ error: "Pairing request body must be empty." });
      return;
    }
    try {
      const pairing = await service.createPairing(userId);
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

  router.post("/broker/mt5/outbound/poll", async (req, res): Promise<void> => {
    const parsed = PollMt5OutboundCommandsBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Poll request is invalid." });
      return;
    }
    try {
      await service.authenticateDevice(
        parsed.data.deviceId,
        req.header("x-mt5-device-token"),
      );
      const result = await service.poll(parsed.data.deviceId);
      res.json(PollMt5OutboundCommandsResponse.parse({
        commands: result.commands.map((command) => ({
          ...command,
          expiresAt: command.expiresAt.toISOString(),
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
      await service.acceptResult({
        ...parsed.data,
        body: parsed.data.body,
      });
      res.json(SubmitMt5OutboundCommandResultResponse.parse({ accepted: true }));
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