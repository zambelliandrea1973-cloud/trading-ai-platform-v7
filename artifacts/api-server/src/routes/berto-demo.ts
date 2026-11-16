import { getAuth } from "@clerk/express";
import { Router, type Request, type Response } from "express";
import { ControlBertoDemoExecutionBody, GetBertoDemoExecutionResponse, GetBertoMt4ConnectionResponse, ReviewBertoDemoSessionResponse } from "@workspace/api-zod";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";
import { startBertoDemo, stopBertoDemo } from "../lib/berto-demo-runtime";
import { getBertoDemoReport } from "../lib/berto-demo-report";
import { reviewBertoNativeSession } from "../lib/berto-native-session-review";
import { checkBertoMt4Report, getBertoMt4Report } from "../lib/berto-mt4-service";

function user(req: Request): string | undefined {
  try {
    const auth = getAuth(req);
    const claim = auth.sessionClaims?.userId;
    return typeof claim === "string" ? claim : auth.userId ?? undefined;
  } catch { return undefined; }
}

export function createBertoDemoRouter(dependencies: {
  resolveUser?: typeof user;
  entitled?: (userId: string, strategyId: string) => Promise<boolean>;
  start?: typeof startBertoDemo;
  stop?: typeof stopBertoDemo;
  report?: typeof getBertoDemoReport;
  review?: typeof reviewBertoNativeSession;
  mt4Report?: typeof getBertoMt4Report;
  checkMt4Report?: typeof checkBertoMt4Report;
} = {}) {
const router = Router();
const resolveUser = dependencies.resolveUser ?? user;
const entitled = dependencies.entitled ?? hasStrategyEntitlement;
const start = dependencies.start ?? startBertoDemo;
const stop = dependencies.stop ?? stopBertoDemo;
const report = dependencies.report ?? getBertoDemoReport;
const mt4Report = dependencies.mt4Report ?? getBertoMt4Report;
const checkMt4Report = dependencies.checkMt4Report ?? checkBertoMt4Report;
async function readMt4(req: Request, res: Response, checkFresh: boolean): Promise<void> {
  const userId = resolveUser(req);
  if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
  if (!await entitled(userId, "BERTO_GOLDEN_SETUP")) {
    res.status(403).json({ error: "BERTO entitlement required" }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const result = await (checkFresh ? checkMt4Report : mt4Report)(userId);
    res.json(GetBertoMt4ConnectionResponse.parse(result));
  } catch (error) {
    req.log?.warn({ err: error }, "Independent MT4 read check unavailable");
    res.status(503).json({ error: "MT4 read check unavailable; no MT5 or PAPER data substituted." });
  }
}
router.get("/strategy-demo/berto-mt4-connection", async (req, res): Promise<void> => {
  await readMt4(req, res, false);
});
router.post("/strategy-demo/berto-mt4-connection/check", async (req, res): Promise<void> => {
  await readMt4(req, res, true);
});
router.post("/strategy-demo/berto-execution/review", async (req, res): Promise<void> => {
  const userId = resolveUser(req);
  if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
  if (!await entitled(userId, "BERTO_GOLDEN_SETUP")) {
    res.status(403).json({ error: "BERTO entitlement required" }); return;
  }
  try {
    res.json(ReviewBertoDemoSessionResponse.parse(await (dependencies.review ?? reviewBertoNativeSession)(userId)));
  } catch (error) {
    req.log?.warn({ err: error }, "Native BERTO history review unavailable; no execution requested");
    res.status(409).json({ error: error instanceof Error ? error.message : "Storico MT5 non verificabile." });
  }
});
router.get("/strategy-demo/berto-execution", async (req, res): Promise<void> => {
  const userId = resolveUser(req);
  if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
  if (!await entitled(userId, "BERTO_GOLDEN_SETUP")) {
    res.status(403).json({ error: "BERTO entitlement required" }); return;
  }
  try {
    res.json(GetBertoDemoExecutionResponse.parse(await report(userId)));
  } catch (error) {
    req.log?.error({ err: error }, "Native BERTO report unavailable");
    res.status(503).json({ error: "Report broker non disponibile; nessun risultato viene inventato." });
  }
});

router.post("/strategy-demo/berto-execution", async (req, res): Promise<void> => {
  const userId = resolveUser(req);
  if (!userId) { res.status(401).json({ error: "Authentication required" }); return; }
  const parsed = ControlBertoDemoExecutionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid DEMO action" }); return; }
  // Stopping owned positions stays possible even after entitlement revocation.
  if (parsed.data.action === "start" && !await entitled(userId, "BERTO_GOLDEN_SETUP")) {
    res.status(403).json({ error: "BERTO entitlement required" }); return;
  }
  try {
    if (parsed.data.action === "start") await start(userId);
    else await stop(userId);
  } catch (error) {
    req.log?.warn({ err: error }, "BERTO DEMO control refused safely");
    res.status(409).json({ error: error instanceof Error ? error.message : "Avvio non autorizzato." }); return;
  }
  try {
    res.json(GetBertoDemoExecutionResponse.parse(await report(userId)));
  } catch (error) {
    req.log?.error({ err: error }, "BERTO control report unavailable");
    res.status(503).json({ error: "Stato da verificare: ricaricare il report prima di riprovare." });
  }
});
return router;
}

export default createBertoDemoRouter();
