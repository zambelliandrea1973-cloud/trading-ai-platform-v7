import { getAuth } from "@clerk/express";
import { Router, type Request } from "express";
import { ControlBertoVariantBody, GetBertoVariantsResponse } from "@workspace/api-zod";
import { BERTO_MAIN_ID, allVariantIds, type BertoProfileId } from "../lib/berto-profiles";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";
import { startBertoDemo, stopBertoDemo } from "../lib/berto-demo-runtime";
import { getBertoVariants, verifyBertoVariant } from "../lib/berto-variants";

function user(req: Request): string | undefined {
  try {
    const auth = getAuth(req), claim = auth.sessionClaims?.userId;
    return typeof claim === "string" ? claim : auth.userId ?? undefined;
  } catch { return undefined; }
}

export function createBertoVariantsRouter(deps: {
  resolveUser?: typeof user; entitled?: typeof hasStrategyEntitlement;
  status?: typeof getBertoVariants; verify?: typeof verifyBertoVariant;
  start?: typeof startBertoDemo; stop?: typeof stopBertoDemo;
} = {}) {
  const router = Router(), identity = deps.resolveUser ?? user, entitled = deps.entitled ?? hasStrategyEntitlement;
  const status = deps.status ?? getBertoVariants, verify = deps.verify ?? verifyBertoVariant;
  const start = deps.start ?? startBertoDemo, stop = deps.stop ?? stopBertoDemo;
  router.get("/strategy-demo/berto-variants", async (req, res): Promise<void> => {
    const owner = identity(req);
    if (!owner) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    try {
      if (!await entitled(owner, BERTO_MAIN_ID)) { res.status(403).json({ error: "Permesso BERTO DEMO richiesto." }); return; }
      res.json(GetBertoVariantsResponse.parse(await status(owner)));
    } catch {
      res.status(503).json({ error: "Stato delle varianti non verificabile. Nessun dato sostitutivo." });
    }
  });
  router.post("/strategy-demo/berto-variants/:variantId", async (req, res): Promise<void> => {
    const owner = identity(req);
    if (!owner) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    const input = ControlBertoVariantBody.strict().safeParse(req.body);
    if (!allVariantIds.includes(req.params.variantId as BertoProfileId) || !input.success ||
      (input.data.action === "verify" && !input.data.deviceId) ||
      (input.data.action !== "verify" && input.data.deviceId !== undefined)) {
      res.status(400).json({ error: "Variante o azione non valida." }); return;
    }
    try {
      // Revocation must never prevent an owner from requesting protective pause.
      if (input.data.action !== "stop" && !await entitled(owner, BERTO_MAIN_ID)) {
        res.status(403).json({ error: "Permesso BERTO DEMO richiesto." }); return;
      }
      const id = req.params.variantId as BertoProfileId;
      if (input.data.action === "verify") await verify(owner, id, input.data.deviceId!);
      else if (input.data.action === "start") await start(owner, id);
      else await stop(owner, id);
      res.json(GetBertoVariantsResponse.parse(await status(owner)));
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : "Verifica DEMO non riuscita." });
    }
  });
  return router;
}
export default createBertoVariantsRouter();
