import { Router, type Request } from "express";
import { getAuth } from "@clerk/express";
import { GetMarketsResponse } from "@workspace/api-zod";
import { axiMarketFeed } from "../lib/axi-market-feed";

const owner = (req: Request) => {
  try { const auth = getAuth(req); return typeof auth.sessionClaims?.userId === "string" ? auth.sessionClaims.userId : auth.userId; }
  catch { return null; }
};
export function createMarketsRouter(deps = { owner, feed: axiMarketFeed }) {
  const router = Router();
  router.get("/markets", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    try { res.json(GetMarketsResponse.parse(await deps.feed.get(user))); }
    catch (error) {
      res.status(503).json({ error: error instanceof Error ? error.message : "Collegamento Axi non disponibile." });
    }
  });
  return router;
}
export default createMarketsRouter();
