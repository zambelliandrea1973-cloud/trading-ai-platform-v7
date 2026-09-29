import assert from "node:assert/strict";
import test from "node:test";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";

const BRIDGE_ENV = {
  MT5_BRIDGE_URL: "https://bridge.example.test",
  MT5_BRIDGE_API_KEY: "bridge-secret",
  MT5_BRIDGE_ALLOWED_HOSTS: "bridge.example.test",
};

const request = {
  accountId: "mt5-account-42",
  symbol: "US500",
  from: "2026-08-24T12:00:00.000Z",
  to: "2026-08-24T12:02:00.000Z",
  limit: 10,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function adapter(fetchImpl: typeof fetch): Mt5BridgeAdapter {
  return new Mt5BridgeAdapter({ env: BRIDGE_ENV, fetchImpl });
}

function accountFetch(accountId = request.accountId): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/account");
    return jsonResponse({
      account: {
        externalAccountId: accountId,
        balance: 1000,
        equity: 1000,
        currency: "USD",
      },
    });
  };
}

test("M1 candle adapter reports a missing native rates endpoint explicitly", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(init?.headers && new Headers(init.headers).get("x-mt5-bridge-key"), "bridge-secret");
    if (url.pathname === "/account") {
      return jsonResponse({
        account: {
          externalAccountId: request.accountId,
          balance: 1000,
          equity: 1000,
          currency: "USD",
        },
      });
    }
    assert.equal(url.pathname, "/rates/m1");
    return jsonResponse({ error: "not found" }, 404);
  };

  await assert.rejects(
    adapter(fetchImpl).getM1Candles(request),
    /M1 rates endpoint is not available \(HTTP 404\)/,
  );
});

test("M1 candle adapter rejects malformed and incomplete native rates", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/account") {
      return jsonResponse({
        account: {
          externalAccountId: request.accountId,
          balance: 1000,
          equity: 1000,
          currency: "USD",
        },
      });
    }
    return jsonResponse({
      accountId: request.accountId,
      symbol: request.symbol,
      brokerSymbol: "US500.cash",
      timeframe: "M1",
      candles: [
        {
          timestamp: "2026-08-24T12:00:00.000Z",
          open: 100,
          high: 99,
          low: 98,
          close: 99,
        },
      ],
    });
  };

  await assert.rejects(
    adapter(fetchImpl).getM1Candles(request),
    /OHLC values are inconsistent/,
  );

  const incompleteFetch = accountFetch();
  const adapterWithEmptyRates = adapter(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/account") return incompleteFetch(input, init);
    return jsonResponse({
      accountId: request.accountId,
      symbol: request.symbol,
      brokerSymbol: "US500.cash",
      timeframe: "M1",
      candles: [],
    });
  });
  await assert.rejects(
    adapterWithEmptyRates.getM1Candles(request),
    /at least one candle/,
  );
});

test("M1 candle adapter returns strictly normalized native OHLC rates", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(new Headers(init?.headers).get("x-mt5-bridge-key"), "bridge-secret");
    if (url.pathname === "/account") {
      return jsonResponse({
        account: {
          externalAccountId: request.accountId,
          balance: 1000,
          equity: 1000,
          currency: "USD",
        },
      });
    }

    assert.equal(url.pathname, "/rates/m1");
    assert.equal(url.searchParams.get("accountId"), request.accountId);
    assert.equal(url.searchParams.get("symbol"), request.symbol);
    assert.equal(url.searchParams.get("from"), request.from);
    assert.equal(url.searchParams.get("to"), request.to);
    assert.equal(url.searchParams.get("limit"), "10");
    return jsonResponse({
      accountId: request.accountId,
      symbol: request.symbol,
      brokerSymbol: "US500.cash",
      timeframe: "M1",
      candles: [
        {
          timestamp: "2026-08-24T12:00:00.000Z",
          open: 100,
          high: 103,
          low: 99,
          close: 102,
        },
        {
          timestamp: "2026-08-24T12:01:00.000Z",
          open: 102,
          high: 104,
          low: 101,
          close: 103,
        },
      ],
    });
  };

  assert.deepEqual(await adapter(fetchImpl).getM1Candles(request), [
    {
      symbol: "US500",
      brokerSymbol: "US500.cash",
      timestamp: "2026-08-24T12:00:00.000Z",
      open: 100,
      high: 103,
      low: 99,
      close: 102,
    },
    {
      symbol: "US500",
      brokerSymbol: "US500.cash",
      timestamp: "2026-08-24T12:01:00.000Z",
      open: 102,
      high: 104,
      low: 101,
      close: 103,
    },
  ]);
});

test("M1 candle adapter rejects a request bound to another MT5 account", async () => {
  let ratesRequested = false;
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/account") {
      return jsonResponse({
        account: {
          externalAccountId: "different-account",
          balance: 1000,
          equity: 1000,
          currency: "USD",
        },
      });
    }
    ratesRequested = true;
    return jsonResponse({});
  };

  await assert.rejects(
    adapter(fetchImpl).getM1Candles(request),
    /does not match the connected MT5 account/,
  );
  assert.equal(ratesRequested, false);
});