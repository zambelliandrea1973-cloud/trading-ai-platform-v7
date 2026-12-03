import { Router, type Request } from "express";
import { getAuth } from "@clerk/express";
import { GetBotOperationsResponse, ControlBotOperationBody, ControlBotOperationResponse } from "@workspace/api-zod";
import { controlBotOperation, getBotOperations } from "../lib/bot-operations";
import { botDefinition } from "../lib/bot-registry";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";

const owner = (req: Request) => {
  try { const auth = getAuth(req); return typeof auth.sessionClaims?.userId === "string" ? auth.sessionClaims.userId : auth.userId; }
  catch { return null; }
};
export function createBotOperationsRouter(deps = {
  owner, entitled: hasStrategyEntitlement, read: getBotOperations, control: controlBotOperation,
}) {
  const router = Router();
  router.get("/bot-operations", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    try { res.json(GetBotOperationsResponse.parse(await deps.read(user))); }
    catch (err) {
      req.log?.warn({ err }, "Unified bot status unavailable");
      res.status(503).json({ error: "Stati registrati non disponibili; nessuna connessione viene presunta." });
    }
  });
  router.post("/bot-operations/:botId/:channel", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    const bot = botDefinition(req.params.botId as string);
    const channel = req.params.channel;
    const input = ControlBotOperationBody.strict().safeParse(req.body);
    if (!bot || !["DEMO", "PAPER"].includes(channel as string) || !input.success) {
      res.status(400).json({ error: "Bot, canale o comando non valido." }); return;
    }
    // Preserve protective pause/close after entitlement revocation.
    if (bot.family !== "ANDREA10" && !["pause", "close"].includes(input.data.action) &&
      !await deps.entitled(user, "BERTO_GOLDEN_SETUP")) {
      res.status(403).json({ error: "Permesso BERTO richiesto." }); return;
    }
    try {
      res.json(ControlBotOperationResponse.parse(await deps.control(user, bot.id, channel as "DEMO" | "PAPER", input.data)));
    } catch (err) {
      req.log?.warn({ err, botId: bot.id, channel }, "Unified bot command refused");
      res.status(409).json({ error: err instanceof Error ? err.message : "Comando non applicato; verificare lo stato prima di riprovare." });
    }
  });
  return router;
}
export default createBotOperationsRouter();
