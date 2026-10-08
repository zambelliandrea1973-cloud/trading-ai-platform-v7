import { getAuth } from "@clerk/express";
import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { GetMt5ReadVerificationResponse } from "@workspace/api-zod";
import { mt5OutboundStore } from "../lib/broker/outbound-postgres-store";
import type { Mt5OutboundStore } from "../lib/broker/outbound-store";
import { createDeviceAdapter, resolveOwnerExecutionDevice } from "../lib/broker/execution-device";
import {
  PostgresReadVerificationStore, verifyNativeReads,
  type ReadVerificationAdapter, type ReadVerificationStore,
} from "../lib/broker/read-verification";

interface Options {
  devices?: Pick<Mt5OutboundStore, "getDevice">;
  reports?: ReadVerificationStore;
  adapter?: ReadVerificationAdapter;
  env?: Record<string, string | undefined>;
  userId?: (req: Request) => string | undefined;
}

export function createMt5ReadVerificationRouter(options: Options = {}) {
  const router = Router();
  const devices = options.devices ?? mt5OutboundStore;
  const reports = options.reports ?? new PostgresReadVerificationStore();
  const env = options.env ?? process.env;
  const userId = options.userId ?? ((req: Request) => {
    try { return getAuth(req).userId ?? undefined; } catch { return undefined; }
  });

  router.route("/broker/mt5/outbound/read-verification")
    .all(async (req, res, next) => {
      const owner = userId(req);
      if (!owner) { res.status(401).json({ error: "Authentication required." }); return; }
      try {
        const deviceId = options.env
          ? env.MT5_OUTBOUND_DEVICE_ID?.trim()
          : (await resolveOwnerExecutionDevice(owner))?.deviceId;
        if (!deviceId || (options.env && env.MT5_BRIDGE_TRANSPORT !== "outbound")) {
          res.status(409).json({ error: "No outbound device selected." }); return;
        }
        const device = await devices.getDevice(deviceId);
        if (!device || device.clerkUserId !== owner || device.status !== "paired") {
          res.status(403).json({ error: "Selected device is not available to this owner." }); return;
        }
        res.locals.mt5VerificationDevice = deviceId;
        res.locals.mt5VerificationOwner = owner;
        next();
      } catch { res.status(503).json({ error: "Device ownership cannot be verified." }); }
    })
    .get(async (_req, res) => {
      try {
        res.set("Cache-Control", "private, no-store");
        res.json(GetMt5ReadVerificationResponse.parse({
          report: await reports.load(res.locals.mt5VerificationDevice),
        }));
      } catch { res.status(503).json({ error: "Verification storage unavailable." }); }
    })
    .post(async (req, res) => {
      if (req.body != null && (typeof req.body !== "object" || Array.isArray(req.body)
        || Object.keys(req.body).length)) {
        res.status(400).json({ error: "Verification request body must be empty." }); return;
      }
      const deviceId: string = res.locals.mt5VerificationDevice;
      const startedAt = new Date();
      const attemptId = randomUUID();
      let claimed = false;
      try {
        claimed = await reports.claim(deviceId, startedAt, attemptId);
        if (!claimed) { res.status(429).json({ error: "Verification already in progress." }); return; }
        const report = await verifyNativeReads(deviceId, options.adapter ?? createDeviceAdapter(deviceId));
        const current = await devices.getDevice(deviceId);
        if (!current || current.status !== "paired" || current.clerkUserId !== res.locals.mt5VerificationOwner) {
          res.status(403).json({ error: "Device ownership changed during verification." }); return;
        }
        if (!(await reports.save(deviceId, attemptId, report))) {
          res.status(503).json({ error: "Verification could not be persisted." }); return;
        }
        res.set("Cache-Control", "private, no-store");
        res.json(GetMt5ReadVerificationResponse.parse({ report }));
      } catch { res.status(503).json({ error: "Native read verification unavailable." }); }
      finally {
        if (claimed) await reports.release(deviceId, attemptId).catch(() => {});
      }
    });
  return router;
}
