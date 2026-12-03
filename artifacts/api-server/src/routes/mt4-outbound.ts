import { getAuth } from "@clerk/express";
import { and, eq } from "drizzle-orm";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  CreateMt4OutboundPairingBody,
  CreateMt4OutboundPairingResponse,
  EnrollMt4OutboundDeviceBody,
  EnrollMt4OutboundDeviceResponse,
  GetMt4OutboundDeviceStatusResponse,
  LinkMt4DemoAccountResponse,
  PollMt4OutboundCommandsBody,
  PollMt4OutboundCommandsResponse,
  SelectMt4OutboundDeviceBody,
  SelectMt4OutboundDeviceResponse,
  SubmitMt4OutboundCommandResultBody,
  SubmitMt4OutboundCommandResultResponse,
} from "@workspace/api-zod";
import { db, brokerConnectionsTable as connections } from "@workspace/db";
import { OutboundRequestError } from "../lib/broker/outbound-store";
import {
  Mt4LinkError, linkOwnerMt4Account, mt4OutboundService, resolveOwnerMt4Device, selectOwnerMt4Device,
} from "../lib/broker/mt4-device";

const TOKEN_HEADER = "x-mt4-device-token";

/** Owner-session routes. MT4 is read-only: there is no execution selection or order path. */
export function createMt4OutboundRouter(): IRouter {
  const router: IRouter = Router();

  router.post("/broker/mt4/outbound/pairing", async (req, res): Promise<void> => {
    const userId = authenticatedUserId(req);
    if (!userId) { res.status(401).json({ error: "Authentication required." }); return; }
    const parsed = CreateMt4OutboundPairingBody.strict().safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: "PC name must contain 1–60 characters." }); return; }
    try {
      const pairing = await mt4OutboundService.createPairing(userId, parsed.data.displayName);
      res.status(201).json(CreateMt4OutboundPairingResponse.parse({
        pairingCode: pairing.pairingCode,
        expiresAt: pairing.expiresAt.toISOString(),
      }));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get("/broker/mt4/outbound/device-status", async (req, res): Promise<void> => {
    const userId = authenticatedUserId(req);
    if (!userId) { res.status(401).json({ error: "Authentication required." }); return; }
    try {
      const [devices, selected, linked] = await Promise.all([
        mt4OutboundService.listDevices(userId),
        resolveOwnerMt4Device(userId),
        db.select({ externalAccountId: connections.externalAccountId }).from(connections).where(and(
          eq(connections.clerkUserId, userId), eq(connections.provider, "axi"),
          eq(connections.venue, "mt4"), eq(connections.mode, "paper"),
        )),
      ]);
      res.json(GetMt4OutboundDeviceStatusResponse.parse({
        selectedDeviceId: selected?.deviceId ?? null,
        linkedAccountId: linked.length === 1 ? linked[0]!.externalAccountId?.trim() || null : null,
        devices: devices.map(({ installation: _installation, terminalType: _terminal, ...device }) => ({
          ...device,
          pairedAt: device.pairedAt.toISOString(),
          lastSeenAt: device.lastSeenAt?.toISOString() ?? null,
        })),
      }));
    } catch (error) {
      req.log.warn({ err: error }, "MT4 device status unavailable");
      res.status(503).json({ error: "MT4 device status is unavailable." });
    }
  });

  router.put("/broker/mt4/outbound/selected-device", async (req, res): Promise<void> => {
    const userId = authenticatedUserId(req);
    if (!userId) { res.status(401).json({ error: "Authentication required." }); return; }
    const parsed = SelectMt4OutboundDeviceBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Invalid device selection." }); return; }
    try {
      const result = await selectOwnerMt4Device(userId, parsed.data.deviceId);
      res.json(SelectMt4OutboundDeviceResponse.parse({ selectedDeviceId: result.selectedDeviceId }));
    } catch (error) {
      if (error instanceof Mt4LinkError) { res.status(error.statusCode).json({ error: error.message }); return; }
      res.status(503).json({ error: "MT4 PC selection unavailable." });
    }
  });

  router.post("/broker/mt4/outbound/link-account", async (req, res): Promise<void> => {
    const userId = authenticatedUserId(req);
    if (!userId) { res.status(401).json({ error: "Authentication required." }); return; }
    try {
      res.json(LinkMt4DemoAccountResponse.parse(await linkOwnerMt4Account(userId)));
    } catch (error) {
      if (error instanceof Mt4LinkError) { res.status(error.statusCode).json({ error: error.message }); return; }
      req.log.warn({ err: error }, "MT4 account link refused safely");
      res.status(409).json({ error: "Il PC MT4 non ha risposto con un conto DEMO verificato; riprova con MT4 aperto." });
    }
  });

  return router;
}

/** Unauthenticated machine routes: device token header only, MT4 devices only. */
export function createMt4OutboundMachineRouter(): IRouter {
  const router: IRouter = Router();

  router.post("/broker/mt4/outbound/enroll", async (req, res): Promise<void> => {
    const parsed = EnrollMt4OutboundDeviceBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Enrollment request is invalid." }); return; }
    try {
      res.status(201).json(EnrollMt4OutboundDeviceResponse.parse(
        await mt4OutboundService.enroll(parsed.data.pairingCode),
      ));
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/broker/mt4/outbound/poll", async (req, res): Promise<void> => {
    const parsed = PollMt4OutboundCommandsBody.strict().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Poll request is invalid." }); return; }
    try {
      await mt4OutboundService.authenticateDevice(parsed.data.deviceId, req.header(TOKEN_HEADER));
      const identity = parsed.data.clientIdentity;
      if (identity && !Number.isSafeInteger(identity.bridgeProtocol)) {
        res.status(400).json({ error: "Poll request is invalid." }); return;
      }
      const leaseCapable = identity?.bridgeProtocol === 2 &&
        identity.bridgeCapabilities.includes("outbound-lease-v2");
      const result = await mt4OutboundService.poll(parsed.data.deviceId, identity, leaseCapable);
      res.json(PollMt4OutboundCommandsResponse.parse({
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

  router.post("/broker/mt4/outbound/result", async (req, res): Promise<void> => {
    const parsed = SubmitMt4OutboundCommandResultBody.safeParse(req.body);
    if (!parsed.success || parsed.data.body === undefined) {
      res.status(400).json({ error: "Result request is invalid." }); return;
    }
    try {
      await mt4OutboundService.authenticateDevice(parsed.data.deviceId, req.header(TOKEN_HEADER));
      const acknowledgment = await mt4OutboundService.acceptResult({ ...parsed.data, body: parsed.data.body });
      res.json(SubmitMt4OutboundCommandResultResponse.parse({ accepted: true, ...acknowledgment }));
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

function sendError(res: Response, error: unknown): void {
  if (error instanceof OutboundRequestError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }
  res.status(503).json({ error: "Outbound MT4 operation is unavailable." });
}

export const mt4OutboundRouter = createMt4OutboundRouter();
export const mt4OutboundMachineRouter = createMt4OutboundMachineRouter();
