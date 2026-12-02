import assert from "node:assert/strict";
import test from "node:test";
import {
  BridgeAuditStore,
  type BridgeAuditRepository,
  type BrokerDataStatusSnapshot,
} from "../src/lib/broker/audit-store";
import type { BrokerAuditEvent } from "../src/lib/broker/contract";
import { Mt4BridgeAdapter } from "../src/lib/broker/mt4-bridge-adapter";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const ENV = {
  MT4_BRIDGE_URL: "https://mt4-bridge.example.test",
  MT4_BRIDGE_API_KEY: "mock-only-secret",
  MT4_BRIDGE_ALLOWED_HOSTS: "mt4-bridge.example.test",
};
const ACCOUNT_ID = "axi-demo-mt4-17";
const BROKER_SYMBOL = "US500.x";

class MemoryRepository implements BridgeAuditRepository {
  events: BrokerAuditEvent[] = [];
  async list(): Promise<BrokerAuditEvent[]> { return this.events; }
  async append(event: BrokerAuditEvent): Promise<void> { this.events.push(event); }
  async loadDataStatus(): Promise<BrokerDataStatusSnapshot | undefined> { return undefined; }
  async saveDataStatus(): Promise<void> {}
}

function account() {
  return {
    account: {
      externalAccountId: ACCOUNT_ID,
      terminalType: "MT4",
      accountEnvironment: "DEMO",
      identityVerified: true,
      connected: true,
      observedAt: NOW.toISOString(),
      balance: 10_000,
      equity: 10_000,
      margin: 10,
      freeMargin: 9_990,
      currency: "USD",
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function adapter(fetchImpl: typeof fetch, authorizer?: () => Promise<{
  authorized: true;
  authorizationId: string;
  settingsHash: string;
  maxPriceDeviation: number;
  authorizedAt: string;
  expiresAt: string;
}>) {
  return new Mt4BridgeAdapter({
    env: ENV,
    fetchImpl,
    now: () => NOW,
    auditStore: new BridgeAuditStore(new MemoryRepository()),
    ...(authorizer ? { demoOrderAuthorizer: authorizer as never } : {}),
  });
}

test("MT4 read metadata retains EA attribution and signed costs without order requests", async () => {
  const methods: string[] = [];
  const source = adapter(async (input, init) => {
    methods.push(init?.method ?? "GET");
    const row = { ticket: "read-ticket", symbol: "US500", side: "buy", volume: 1,
      openPrice: 7400, closePrice: 7410, openedAt: NOW.toISOString(),
      closedAt: NOW.toISOString(), status: "closed", magic: 260947,
      comment: "RR 7400 E", profit: 10, commission: -2, swap: -1 };
    return json(new URL(String(input)).pathname === "/positions" ? { positions: [row] } : { history: [row] });
  });
  const [position] = await source.getPositions();
  const [closed] = await source.getHistory();
  assert.equal(position.magic, 260947);
  assert.equal(position.comment, "RR 7400 E");
  assert.equal(closed.magic, 260947);
  assert.equal(closed.commission, -2);
  assert.equal(closed.swap, -1);
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("MT4 adapter reads its own exact account-scoped native rates with MT4 provenance", async () => {
  const requestedMethods: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requestedMethods.push(`${init?.method ?? "GET"}:${url.pathname}`);
    assert.equal(new Headers(init?.headers).get("x-mt4-bridge-key"), "mock-only-secret");
    if (url.pathname === "/account") return json(account());
    if (url.pathname === "/symbols") {
      assert.equal(url.searchParams.get("accountId"), ACCOUNT_ID);
      return json({
        accountId: ACCOUNT_ID,
        symbols: [{ symbol: "US500", brokerSymbol: BROKER_SYMBOL, timeframes: ["M1"] }],
      });
    }
    if (url.pathname === "/rates") {
      assert.equal(url.searchParams.get("symbol"), BROKER_SYMBOL);
      assert.equal(url.searchParams.get("normalizedSymbol"), "US500");
      return json({
        accountId: ACCOUNT_ID,
        normalizedSymbol: "US500",
        brokerSymbol: BROKER_SYMBOL,
        timeframe: "M1",
        provenance: { source: "mt4-terminal", dataType: "native-rates" },
        candles: [{
          timestamp: "2026-11-24T11:59:00.000Z",
          open: 6_000,
          high: 6_002,
          low: 5_999,
          close: 6_001,
          tickVolume: 29,
        }],
      });
    }
    throw new Error(`Unexpected mocked path: ${url.pathname}`);
  };
  const instance = adapter(fetchImpl);
  const candles = await instance.getNativeCandles({
    accountId: ACCOUNT_ID,
    symbol: "US500",
    timeframe: "M1",
    count: 1,
  });

  assert.equal(instance.venue, "mt4");
  assert.equal(candles[0]?.brokerSymbol, BROKER_SYMBOL);
  assert.equal(candles[0]?.provenance.source, "mt4-terminal");
  assert.equal(candles[0]?.volume, 29);
  assert.deepEqual(requestedMethods, ["GET:/account", "GET:/symbols", "GET:/rates"]);
});

test("MT4 fails closed when the bridge claims MT5 or old/unverified rates provenance", async () => {
  const wrongType: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/account") {
      return json({ account: { ...account().account, terminalType: "MT5" } });
    }
    throw new Error("MT4 must reject before mapping/rates.");
  };
  await assert.rejects(
    adapter(wrongType).getNativeCandles({
      accountId: ACCOUNT_ID,
      symbol: "US500",
      timeframe: "M1",
      count: 1,
    }),
    /freshly verified connected MT4 account/,
  );

  const badProvenance: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/account") return json(account());
    if (path === "/symbols") {
      return json({ accountId: ACCOUNT_ID, symbols: [{ symbol: "US500", brokerSymbol: BROKER_SYMBOL, timeframes: ["M1"] }] });
    }
    return json({
      accountId: ACCOUNT_ID,
      normalizedSymbol: "US500",
      brokerSymbol: BROKER_SYMBOL,
      timeframe: "M1",
      provenance: { source: "mt5-terminal", dataType: "native-rates" },
      candles: [{ timestamp: "2026-11-24T11:59:00.000Z", open: 1, high: 2, low: 1, close: 1, volume: 1 }],
    });
  };
  await assert.rejects(
    adapter(badProvenance).getNativeCandles({
      accountId: ACCOUNT_ID,
      symbol: "US500",
      timeframe: "M1",
      count: 1,
    }),
    /MT4 rates provenance/,
  );
});

test("MT4 account-scoped executable quote retains exact broker symbol and terminal provenance", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === "/account") return json(account());
    if (url.pathname === "/symbols") {
      return json({
        accountId: ACCOUNT_ID,
        symbols: [{ symbol: "US500", brokerSymbol: BROKER_SYMBOL, timeframes: ["M1"] }],
      });
    }
    if (url.pathname === "/quote") {
      assert.equal(url.searchParams.get("accountId"), ACCOUNT_ID);
      assert.equal(url.searchParams.get("normalizedSymbol"), "US500");
      assert.equal(url.searchParams.get("brokerSymbol"), BROKER_SYMBOL);
      return json({
        accountId: ACCOUNT_ID,
        normalizedSymbol: "US500",
        brokerSymbol: BROKER_SYMBOL,
        terminalType: "MT4",
        quote: {
          accountId: ACCOUNT_ID,
          brokerSymbol: BROKER_SYMBOL,
          bid: 6_000,
          ask: 6_000.5,
          timestamp: NOW.toISOString(),
          provenance: { source: "mt4-terminal", dataType: "executable-quote" },
        },
      });
    }
    throw new Error(`Unexpected mocked path: ${url.pathname}`);
  };
  const quote = await adapter(fetchImpl).getVerifiedQuote(ACCOUNT_ID, "US500");
  assert.equal(quote.accountId, ACCOUNT_ID);
  assert.equal(quote.brokerSymbol, BROKER_SYMBOL);
  assert.equal(quote.provenance.source, "mt4-terminal");
  assert.deepEqual(calls, ["/account", "/account", "/symbols", "/quote"]);
});

test("MT4 PAPER market context verifies DEMO provenance and stays read-only", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push(`${method}:${url.pathname}`);
    if (url.pathname === "/account") return json(account());
    if (url.pathname === "/symbols") {
      return json({ accountId: ACCOUNT_ID,
        symbols: [{ symbol: "US500", brokerSymbol: BROKER_SYMBOL, timeframes: ["M1"] }] });
    }
    if (url.pathname === "/demo/order-context") {
      return json({
        accountId: ACCOUNT_ID, identityVerified: true, accountEnvironment: "DEMO",
        terminalType: "MT4", normalizedSymbol: "US500", brokerSymbol: BROKER_SYMBOL,
        observedAt: NOW.toISOString(),
        quote: { accountId: ACCOUNT_ID, brokerSymbol: BROKER_SYMBOL, bid: 6_000, ask: 6_000.5,
          timestamp: NOW.toISOString(),
          provenance: { source: "mt4-terminal", dataType: "executable-quote" } },
        contract: { currency: "USD", pointValuePerUnit: 1, marginRequiredPerLot: 100,
          minimumLot: 0.01, lotStep: 0.01, maximumLot: 100 },
      });
    }
    throw new Error(`Unexpected mocked path: ${url.pathname}`);
  };
  const context = await adapter(fetchImpl).getPaperMarketContext(ACCOUNT_ID, "US500");
  assert.equal(context.brokerSymbol, BROKER_SYMBOL);
  assert.equal(context.marginRequiredPerLot, 100);
  assert.equal(context.quoteAt, NOW.toISOString());
  assert.deepEqual(calls, ["GET:/account", "GET:/account", "GET:/symbols", "GET:/demo/order-context"]);
});

test("MT4 DEMO order path requires broker context, fresh quote, settings approval and server SL ack", async () => {
  let postCount = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/account") return json(account());
    if (url.pathname === "/demo/order-context") {
      return json({
        accountId: ACCOUNT_ID,
        terminalType: "MT4",
        accountEnvironment: "DEMO",
        identityVerified: true,
        observedAt: NOW.toISOString(),
        normalizedSymbol: "US500",
        brokerSymbol: BROKER_SYMBOL,
        quote: {
          accountId: ACCOUNT_ID,
          brokerSymbol: BROKER_SYMBOL,
          bid: 6_000,
          ask: 6_000.5,
          timestamp: NOW.toISOString(),
          provenance: { source: "mt4-terminal", dataType: "executable-quote" },
        },
        contract: {
          pointValuePerUnit: 1,
          currency: "USD",
          marginRequiredPerLot: 100,
          minimumLot: 0.01,
          lotStep: 0.01,
          maximumLot: 100,
        },
      });
    }
    if (url.pathname === "/demo/orders") {
      postCount++;
      assert.equal(init?.method, "POST");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.terminalType, "MT4");
      assert.equal(body.accountId, ACCOUNT_ID);
      return json({
        accountId: ACCOUNT_ID,
        accountEnvironment: "DEMO",
        terminalType: "MT4",
        authorizationId: "server-review-1",
        settingsHash: "settings-current",
        clientProposalId: "proposal-1",
        normalizedSymbol: "US500",
        brokerSymbol: BROKER_SYMBOL,
        side: "buy",
        status: "filled",
        externalId: "order-1",
        positionId: "position-1",
        volume: 0.1,
        fillPrice: 6_000.5,
        filledAt: NOW.toISOString(),
        serverStopLoss: { confirmed: true, price: 5_987.5 },
      });
    }
    throw new Error(`Unexpected mocked path: ${url.pathname}`);
  };
  const instance = adapter(fetchImpl, async () => ({
    authorized: true,
    authorizationId: "server-review-1",
    settingsHash: "settings-current",
    maxPriceDeviation: 1,
    authorizedAt: NOW.toISOString(),
    expiresAt: "2026-11-24T12:00:30.000Z",
  }));
  const receipt = await instance.submitDemoOrder({
    userId: "user-1",
    tradingAccountId: "trading-1",
    brokerConnectionId: "connection-1",
    symbol: "US500",
    side: "buy",
    volume: 0.1,
    stopLoss: 5_987.5,
    expectedPrice: 6_000.5,
    clientProposalId: "proposal-1",
    requestedMode: "DEMO",
    expectedAccountId: ACCOUNT_ID,
    expectedTerminalType: "MT4",
  });
  assert.equal(receipt.brokerConfirmed, true);
  assert.equal(receipt.serverStopLossConfirmed, true);
  assert.equal(receipt.positionId, "position-1");
  assert.equal(postCount, 1);
  await assert.rejects(
    instance.submitOrder({
      userId: "user-1",
      tradingAccountId: "trading-1",
      brokerConnectionId: "connection-1",
      symbol: "US500",
      side: "buy",
      volume: 0.1,
      clientProposalId: "generic",
    }),
    /disabled/,
  );
});