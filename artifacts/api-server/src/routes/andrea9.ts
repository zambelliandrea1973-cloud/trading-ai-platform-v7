import { Router, type Request } from "express";
import { getAuth } from "@clerk/express";
import { CheckAndrea9ResearchArchiveResponse, ControlAndrea9Body, GetAndrea9Response } from "@workspace/api-zod";
import { Andrea9Control, checkAndrea9ResearchArchive, controlAndrea9, getAndrea9 } from "../lib/andrea9-service";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";

const owner = (req: Request) => {
  try { const auth = getAuth(req); return typeof auth.sessionClaims?.userId === "string" ? auth.sessionClaims.userId : auth.userId; }
  catch { return null; }
};
export function createAndrea9Router(deps = {
  owner, entitled: hasStrategyEntitlement, get: getAndrea9, control: controlAndrea9,
  checkArchive: checkAndrea9ResearchArchive,
}) {
  const router = Router();
  const archiveChecksInFlight = new Set<string>();
  router.get("/strategy-demo/andrea9", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    if (!await deps.entitled(user, "BERTO_GOLDEN_SETUP")) { res.status(403).json({ error: "Permesso simulazioni BERTO richiesto." }); return; }
    try { res.json(GetAndrea9Response.parse(await deps.get(user))); }
    catch (error) { req.log?.error({ err: error }, "Andrea9 report unavailable"); res.status(503).json({ error: "Report Andrea9 indisponibile; nessun risultato sostitutivo." }); }
  });
  router.post("/strategy-demo/andrea9", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    const apiInput = ControlAndrea9Body.strict().safeParse(req.body);
    const input = apiInput.success ? Andrea9Control.safeParse(apiInput.data) : apiInput;
    if (!input.success) { res.status(400).json({ error: "Parametri Andrea9 non validi; rischio massimo 0,5% e LIVE non disponibile." }); return; }
    if (!["pause", "close"].includes(input.data.action) && !await deps.entitled(user, "BERTO_GOLDEN_SETUP")) {
      res.status(403).json({ error: "Permesso simulazioni BERTO richiesto." }); return;
    }
    try {
      await deps.control(user, input.data);
      res.json(GetAndrea9Response.parse(await deps.get(user)));
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : "Controllo Andrea9 non disponibile." });
    }
  });
  router.post("/strategy-demo/andrea9/research-archive-check", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    if (!await deps.entitled(user, "BERTO_GOLDEN_SETUP")) {
      res.status(403).json({ error: "Permesso simulazioni BERTO richiesto." }); return;
    }
    if (archiveChecksInFlight.has(user)) {
      res.status(429).json({ error: "Una verifica dello storico Andrea9 è già in corso." }); return;
    }
    archiveChecksInFlight.add(user);
    try {
      const report = await deps.checkArchive(user);
      res.json(CheckAndrea9ResearchArchiveResponse.parse(report));
    } catch (error) {
      req.log?.warn({ errorName: error instanceof Error ? error.name : "UnknownError" },
        "Andrea9 native archive boundary check unavailable");
      res.status(409).json({ error: "Bridge associato, conto EUR DEMO o storico MT5 non verificabili." });
    } finally {
      archiveChecksInFlight.delete(user);
    }
  });
  return router;
}
export default createAndrea9Router();
