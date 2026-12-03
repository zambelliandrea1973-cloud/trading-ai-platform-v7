import { Router, type IRouter } from "express";
import healthRouter from "./health";
import tradingAccountsRouter from "./trading-accounts";
import tradingRouter from "./trading";
import marketsRouter from "./markets";
import andrea9Router from "./andrea9";
import andrea10Router from "./andrea10";
import brokerRouter, { mt5HeartbeatRouter } from "./broker";
import mt5OutboundRouter, { mt5OutboundMachineRouter } from "./mt5-outbound";
import { mt4OutboundRouter, mt4OutboundMachineRouter } from "./mt4-outbound";
import fundamentalsRouter from "./fundamentals";
import decisionRouter from "./decision";
import v72Router from "./v72";
import strategyControlRouter from "./strategy-control";
import strategyComparisonRouter from "./strategy-comparison";
import strategyEntitlementsRouter from "./strategy-entitlements";
import strategyDemoRouter from "./strategy-demo";
import strategyDemoCycleRouter from "./strategy-demo-cycle";
import strategyOperationalRouter from "./strategy-operational";
import bertoDemoRouter from "./berto-demo";
import bertoVariantsRouter from "./berto-variants";
import bertoSimulationsRouter from "./berto-simulations";
import botOperationsRouter from "./bot-operations";
import { requireAuth } from "../middlewares/require-auth";

const router: IRouter = Router();

router.use(healthRouter);
// The bridge has no Clerk session. This one endpoint authenticates with its
// dedicated bridge key and IP allowlist inside the route.
router.use(mt5HeartbeatRouter);
// Outbound clients authenticate with their own paired device credential.
// These routes cannot dispatch orders or change the existing heartbeat policy.
router.use(mt5OutboundMachineRouter);
router.use(mt4OutboundMachineRouter);
router.use(requireAuth);
router.use(tradingAccountsRouter);
router.use(mt5OutboundRouter);
router.use(mt4OutboundRouter);
router.use(tradingRouter);
router.use(marketsRouter);
router.use(andrea9Router);
router.use(andrea10Router);
router.use(fundamentalsRouter);
router.use(decisionRouter);
router.use(v72Router);
router.use(strategyControlRouter);
router.use(strategyComparisonRouter);
router.use(strategyEntitlementsRouter);
router.use(strategyDemoRouter);
router.use(strategyDemoCycleRouter);
router.use(strategyOperationalRouter);
router.use(bertoDemoRouter);
router.use(bertoVariantsRouter);
router.use(bertoSimulationsRouter);
router.use(botOperationsRouter);
router.use(brokerRouter);

export default router;
