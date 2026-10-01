import assert from "node:assert/strict";
import test from "node:test";
import { BridgeAuditStore, type BridgeAuditRepository } from "../src/lib/broker/audit-store";
import type { BrokerAuditEvent, BrokerDataStatus, BrokerDataEndpoint } from "../src/lib/broker/contract";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const ACCOUNT_ID = "axi-demo-mt5-22";
const ENV = {
  MT5_BRIDGE_URL: "https://mt5-bridge.example.test",
  MT5_BRIDGE_API_KEY: "mock-only-secret",
  MT5_BRIDGE_ALLOWED_HOSTS: "mt5-bridge.example.test",
};

class MemoryRepository implements BridgeAuditRepository {
  events: BrokerAuditEvent[] = [];
  async list(): Promise<BrokerAuditEvent[]> { return this.events; }
  async append(event: BrokerAuditEvent): Promise<void> { this.events.push(event); }
  async loadDataStatus() { return undefined; }
  async saveDataStatus(_endpoint: BrokerDataEndpoint, _status: BrokerDataStatus): Promise<void> {}
}

function account() {
  return {
    account: {
      externalAccountId: ACCOUNT_ID,
      terminalType: "MT5",
      accountEnvironment: "DEMO",
      identityVerified: true,
      connected: true,
      observedAt: NOW.toISOString(),
      balance: 1_000,
      equity: 1_000,
      margin: 0,
      freeMargin: 1_000,
      currency: "USD",
    },
  };
}

function context() {
  return {
    accountId: ACCOUNT_ID,
    terminalType: "MT5",
    accountEnvironment: "DEMO",
    identityVerified: true,
    observedAt: NOW.toISOString(),
    normalizedSymbol: "US500",
    brokerSymbol: "US500.cash",
    quote: {
      accountId: ACCOUNT_ID,
      brokerSymbol: "US500.cash",
      bid: 6_000,
      ask: 6_000.5,
      timestamp: NOW.toISOString(),
      provenance: { source: "mt5-terminal", dataType: "executable-quote" },
    },
    contract: {
      pointValuePerUnit: 1,
      currency: "USD",
      marginRequiredPerLot: 100,
      minimumLot: 0.01,
      lotStep: 0.01,
      maximumLot: 100,
    },
  };
}

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

test("MT5 sends only a separately authorized DEMO request and requires terminal SL acknowledgement", async () => {
  const paths: string[] = [];
  const repository = new MemoryRepository();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    paths.push(`${init?.method ?? "GET"}:${url.pathname}`);
    assert.equal(new Headers(init?.headers).get("x-mt5-bridge-key"), "mock-only-secret");
    if (url.pathname === "/account") return response(account());
    if (url.pathname === "/demo/order-context") return response(context());
    if (url.pathname === "/demo/orders") {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.terminalType, "MT5");
      assert.equal(body.accountId, ACCOUNT_ID);
      return response({
        accountId: ACCOUNT_ID,
        accountEnvironment: "DEMO",
        terminalType: "MT5",
        authorizationId: "review-17",
        settingsHash: "settings-hash-current",
        clientProposalId: "proposal-17",
        normalizedSymbol: "US500",
        brokerSymbol: "US500.cash",
        side: "buy",
        status: "filled",
        externalId: "deal-17",
        positionId: "position-17",
        volume: 0.1,
        fillPrice: 6_000.5,
        filledAt: NOW.toISOString(),
        serverStopLoss: { confirmed: true, price: 5_987.5 },
      });
    }
    throw new Error(`Unexpected mocked path: ${url.pathname}`);
  };
  const adapter = new Mt5BridgeAdapter({
    env: ENV,
    fetchImpl,
    now: () => NOW,
    auditStore: new BridgeAuditStore(repository),
    demoOrderAuthorizer: async () => ({
      authorized: true,
      authorizationId: "review-17",
      settingsHash: "settings-hash-current",
      maxPriceDeviation: 1,
      authorizedAt: NOW.toISOString(),
      expiresAt: "2026-11-24T12:00:30.000Z",
    }),
  });
  const receipt = await adapter.submitDemoOrder({
    userId: "user-1",
    tradingAccountId: "trading-1",
    brokerConnectionId: "connection-1",
    symbol: "US500",
    side: "buy",
    volume: 0.1,
    stopLoss: 5_987.5,
    expectedPrice: 6_000.5,
    clientProposalId: "proposal-17",
    requestedMode: "DEMO",
    expectedAccountId: ACCOUNT_ID,
    expectedTerminalType: "MT5",
  });
  assert.equal(receipt.brokerConfirmed, true);
  assert.equal(receipt.serverStopLossConfirmed, true);
  assert.equal(receipt.positionId, "position-17");
  assert.deepEqual(paths, [
    "GET:/account",
    "GET:/demo/order-context",
    "POST:/demo/orders",
  ]);
  assert.equal(repository.events.at(-1)?.event, "demo.order.filled");
});

test("MT5 refuses old/UNKNOWN/REAL account snapshots and LIVE mode without a POST", async () => {
  let posts = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/account") {
      return response({
        account: {
          externalAccountId: ACCOUNT_ID,
          balance: 1_000,
          equity: 1_000,
          currency: "USD",
        },
      });
    }
    if (url.pathname === "/demo/order-context") return response(context());
    posts++;
    return response({});
  };
  const adapter = new Mt5BridgeAdapter({
    env: ENV,
    fetchImpl,
    now: () => NOW,
    auditStore: new BridgeAuditStore(new MemoryRepository()),
    demoOrderAuthorizer: async () => ({
      authorized: true,
      authorizationId: "review-18",
      settingsHash: "current",
      maxPriceDeviation: 1,
      authorizedAt: NOW.toISOString(),
      expiresAt: "2026-11-24T12:00:30.000Z",
    }),
  });
  const request = {
    userId: "user-1",
    tradingAccountId: "trading-1",
    brokerConnectionId: "connection-1",
    symbol: "US500",
    side: "buy" as const,
    volume: 0.1,
    stopLoss: 5_987.5,
    expectedPrice: 6_000.5,
    clientProposalId: "proposal-18",
    requestedMode: "DEMO" as const,
    expectedAccountId: ACCOUNT_ID,
    expectedTerminalType: "MT5" as const,
  };
  await assert.rejects(adapter.submitDemoOrder(request), /fresh broker-verified DEMO account identity/);
  await assert.rejects(
    adapter.submitDemoOrder({ ...request, requestedMode: "LIVE" } as unknown as typeof request),
    /LIVE and unspecified order modes are always refused/,
  );
  assert.equal(posts, 0);
});