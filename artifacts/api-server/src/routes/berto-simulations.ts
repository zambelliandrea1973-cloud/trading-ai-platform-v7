import { Router, type Request } from "express";
import { getAuth } from "@clerk/express";
import { ControlBertoSimulationBody, GetBertoSimulationsResponse, GetBertoSimulationSymbolsResponse,
  GetTradeHistoryQueryParams, GetTradeHistoryResponse } from "@workspace/api-zod";
import { hasStrategyEntitlement } from "../lib/strategyEntitlements";
import { controlSimulation, getSimulations, getSimulationSymbols } from "../lib/berto-simulation-service";
import { getTradeHistory, tradeHistoryStrategies } from "../lib/trade-history";

function owner(req: Request) {
  try { const a = getAuth(req); return typeof a.sessionClaims?.userId === "string" ? a.sessionClaims.userId : a.userId; }
  catch { return null; }
}
export function createBertoSimulationsRouter(deps = {
  owner, entitled: hasStrategyEntitlement, get: getSimulations, control: controlSimulation, symbols: getSimulationSymbols,
  history: getTradeHistory,
}) {
  const router = Router();
  router.get("/strategy-demo/berto-simulations", async (req, res): Promise<void> => {
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    if (!await deps.entitled(user, "BERTO_GOLDEN_SETUP")) { res.status(403).json({ error: "Permesso BERTO richiesto." }); return; }
    try { res.json(GetBertoSimulationsResponse.parse(await deps.get(user))); }
    catch { res.status(503).json({ error: "Confronto non disponibile: nessun risultato inventato." }); }
  });
  router.get("/strategy-demo/trade-history", async (req, res): Promise<void> => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    if (!await deps.entitled(user, "BERTO_GOLDEN_SETUP")) {
      res.status(403).json({ error: "Permesso simulazioni BERTO richiesto." }); return;
    }
    const rawQuery = req.query as Record<string, unknown>;
    const parsedQuery = {
      ...rawQuery,
      from: typeof rawQuery.from === "string" ? new Date(rawQuery.from) : rawQuery.from,
      to: typeof rawQuery.to === "string" ? new Date(rawQuery.to) : rawQuery.to,
    };
    const query = GetTradeHistoryQueryParams.safeParse(parsedQuery);
    if (!query.success || !tradeHistoryStrategies.includes(query.data?.strategyId) ||
      (query.data?.from && query.data?.to && query.data.from >= query.data.to)) {
      res.status(400).json({ error: "Bot, intervallo o pagina dello storico non validi." }); return;
    }
    try {
      const input = { ...query.data, from: query.data.from?.toISOString(), to: query.data.to?.toISOString() };
      res.json(GetTradeHistoryResponse.parse(await deps.history(user, input)));
    } catch (error) {
      req.log?.error({ err: error }, "Recorded trade history unavailable");
      res.status(503).json({ error: "Storico registrato non disponibile; nessun dato sostitutivo." });
    }
  });
  router.get("/strategy-demo/berto-simulations/symbols", async (req, res): Promise<void> => {
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    if (!await deps.entitled(user, "BERTO_GOLDEN_SETUP")) { res.status(403).json({ error: "Permesso BERTO richiesto." }); return; }
    try { res.json(GetBertoSimulationSymbolsResponse.parse(await deps.symbols(user))); }
    catch { res.status(503).json({ error: "Inventario non disponibile dal collegamento MT5 già associato a BERTO 1. Nessun simbolo viene indovinato." }); }
  });
  router.post("/strategy-demo/berto-simulations/:strategyId", async (req, res): Promise<void> => {
    const user = deps.owner(req);
    if (!user) { res.status(401).json({ error: "Accesso richiesto." }); return; }
    const input = ControlBertoSimulationBody.strict().safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: "Configurazione simulazione non valida." }); return; }
    if (!["pause", "close"].includes(input.data.action) && !await deps.entitled(user, "BERTO_GOLDEN_SETUP")) {
      res.status(403).json({ error: "Permesso BERTO richiesto." }); return;
    }
    try {
      await deps.control(user, req.params.strategyId as string, input.data);
      res.json(GetBertoSimulationsResponse.parse(await deps.get(user)));
    } catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "Comando simulazione non riuscito." }); }
  });
  return router;
}
export default createBertoSimulationsRouter();
