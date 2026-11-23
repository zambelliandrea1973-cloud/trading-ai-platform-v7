import { getAuth } from "@clerk/express";
import { Router, type Request, type Response } from "express";
import { RegisterTradingAccountBody, AssignAccountHistoryBody } from "@workspace/api-zod";
import { getTradingAccountContext } from "../lib/broker/account-context";
import { AccountIsolationError } from "../lib/broker/account-isolation";
import {
  accountSummary, AccountConflictError, assignHistoricalMemory,
  listOwnedTradingAccounts, listUnassignedHistory, registerOwnedTradingAccount,
} from "../lib/broker/trading-accounts";

function owner(req: Request) {
  const auth = getAuth(req);
  const id = auth?.sessionClaims?.userId ?? auth?.userId;
  if (typeof id !== "string" || !id.trim()) throw new AccountIsolationError("Authentication required.");
  return id;
}
function fail(res: Response, error: unknown) {
  if (error instanceof AccountIsolationError) res.status(403).json({ error: error.message });
  else if (error instanceof AccountConflictError) res.status(409).json({ error: error.message });
  else res.status(503).json({ error: "Trading-account service unavailable." });
}
const router = Router();
router.use("/trading-accounts", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
});
router.get("/trading-accounts", async (req, res) => {
  try { res.json((await listOwnedTradingAccounts(owner(req))).map(accountSummary)); }
  catch (error) { fail(res, error); }
});
router.post("/trading-accounts", async (req, res) => {
  const parsed = RegisterTradingAccountBody.strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid account registration." }); return; }
  try { res.status(201).json(accountSummary(await registerOwnedTradingAccount(owner(req), parsed.data))); }
  catch (error) { fail(res, error); }
});
router.get("/trading-accounts/unassigned-history", async (req, res) => {
  try {
    res.json((await listUnassignedHistory(owner(req))).map(row => ({ ...row, createdAt: row.createdAt.toISOString() })));
  } catch (error) { fail(res, error); }
});
router.post("/trading-accounts/assign-history", async (req, res) => {
  const parsed = AssignAccountHistoryBody.strict().safeParse(req.body);
  if (!parsed.success || !Number.isSafeInteger(parsed.data.recordId)) {
    res.status(400).json({ error: "Select one history record and explicitly confirm attribution." }); return;
  }
  try { res.json(await assignHistoricalMemory(getTradingAccountContext(req), parsed.data.recordId)); }
  catch (error) { fail(res, error); }
});
export default router;
