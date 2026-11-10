import { Router, type Request } from "express";
import { getAuth } from "@clerk/express";
import { ControlAndrea10Body, GetAndrea10Response } from "@workspace/api-zod";
import { control, report } from "../lib/andrea10/service";

const owner = (req: Request) => {
  const auth = getAuth(req);
  return typeof auth.sessionClaims?.userId === "string" ? auth.sessionClaims.userId : auth.userId;
};
export function createAndrea10Router(deps = { owner, control, report }) {
  const router = Router();
  router.get("/andrea10", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    try { res.json(GetAndrea10Response.parse(await deps.report(user))); }
    catch (err) { req.log?.warn({ err }, "ANDREA10 report unavailable"); res.status(503).json({ error: "Report ANDREA10 non disponibile." }); }
  });
  router.post("/andrea10", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    const parsed = ControlAndrea10Body.strict().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Comando ANDREA10 non valido; LIVE non è ammesso." }); return; }
    try { res.json(GetAndrea10Response.parse(await deps.control(user, parsed.data))); }
    catch (err) { res.status(409).json({ error: err instanceof Error ? err.message : "Attivazione bloccata." }); }
  });
  return router;
}
export default createAndrea10Router();
