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
const brokerSymbol = "US500.cash";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function adapter(fetchImpl: typeof fetch): Mt5BridgeAdapter {
  return new Mt5BridgeAdapter({ env: BRIDGE_ENV, fetchImpl });
}

function accountResponse(accountId = request.accountId): Response {
  return jsonResponse({
    account: {
      externalAccountId: accountId,
      balance: 1000,
      equity: 1000,
      currency: "USD",
    },
  });
}

function symbolsResponse(
  accountId = request.accountId,
  symbol = request.symbol,
  mappedSymbol = brokerSymbol,
  timeframes = ["M1"],
): Response {
  return jsonResponse({
    accountId,
    symbols: [{ symbol, brokerSymbol: mappedSymbol, timeframes }],
  });
}

function ratesResponse(candles: unknown[] = [{
  timestamp: "2026-08-24T12:00:00.000Z",
  open: 100,
  high: 103,
  low: 99,
  close: 102,
  tickVolume: 150,
}]): Response {
  return jsonResponse({
    accountId: request.accountId,
    normalizedSymbol: request.symbol,
    brokerSymbol,
    timeframe: "M1",
    provenance: { source: "mt5-terminal", dataType: "native-rates" },
    candles,
  });
}

function readOnlyFetch(
  rates: (url: URL) => Response = () => ratesResponse(),
  symbolList: () => Response = () => symbolsResponse(),
): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    assert.equal(init?.method ?? "GET", "GET");
    assert.equal(
      new Headers(init?.headers).get("x-mt5-bridge-key"),
      "bridge-secret",
    );
    if (url.pathname === "/account") return accountResponse();
    if (url.pathname === "/symbols") {
      assert.equal(url.searchParams.get("accountId"), request.accountId);
      return symbolList();
    }
    return rates(url);
  };
}

test("legacy M1 candle API returns its compatible shape using verified native rates", async () => {
  const fetchImpl = readOnlyFetch((url) => {
    assert.equal(url.pathname, "/rates");
    assert.equal(url.searchParams.get("accountId"), request.accountId);
    assert.equal(url.searchParams.get("symbol"), brokerSymbol);
    assert.equal(url.searchParams.get("normalizedSymbol"), "US500");
    assert.equal(url.searchParams.get("timeframe"), "M1");
    assert.equal(url.searchParams.get("from"), request.from);
    assert.equal(url.searchParams.get("to"), request.to);
    assert.equal(url.searchParams.has("count"), false);
    return ratesResponse([
      {
        timestamp: "2026-08-24T12:00:00.000Z",
        open: 100,
        high: 103,
        low: 99,
        close: 102,
        tickVolume: 150,
      },
      {
        timestamp: "2026-08-24T12:01:00.000Z",
        open: 102,
        high: 104,
        low: 101,
        close: 103,
        tickVolume: 125,
      },
    ]);
  });
  assert.deepEqual(await adapter(fetchImpl).getM1Candles(request), [
    {
      symbol: "US500",
      brokerSymbol,
      timestamp: "2026-08-24T12:00:00.000Z",
      open: 100,
      high: 103,
      low: 99,
      close: 102,
    },
    {
      symbol: "US500",
      brokerSymbol,
      timestamp: "2026-08-24T12:01:00.000Z",
      open: 102,
      high: 104,
      low: 101,
      close: 103,
    },
  ]);
});

test("generic count reads include volume, UTC timestamp and explicit provenance", async () => {
  const fetchImpl = readOnlyFetch((url) => {
    assert.equal(url.searchParams.get("timeframe"), "M1");
    assert.equal(url.searchParams.get("count"), "3");
    assert.equal(url.searchParams.has("from"), false);
    assert.equal(url.searchParams.has("to"), false);
    return ratesResponse();
  });
  const candles = await adapter(fetchImpl).getNativeCandles({
    accountId: request.accountId,
    symbol: "US500",
    timeframe: "M1",
    count: 3,
  });
  assert.equal(candles[0].volume, 150);
  assert.equal(candles[0].timestamp, "2026-08-24T12:00:00.000Z");
  assert.deepEqual(candles[0].provenance, {
    source: "mt5-terminal",
    dataType: "native-rates",
    retrievedAt: candles[0].provenance.retrievedAt,
    bridgeVersion: undefined,
  });
});

test("US500 M1 reads support previous-session UTC history ranges", async () => {
  const from = "2026-08-21T13:30:00.000Z";
  const to = "2026-08-21T20:00:00.000Z";
  const fetchImpl = readOnlyFetch((url) => {
    assert.equal(url.searchParams.get("normalizedSymbol"), "US500");
    assert.equal(url.searchParams.get("symbol"), brokerSymbol);
    assert.equal(url.searchParams.get("timeframe"), "M1");
    assert.equal(url.searchParams.get("from"), from);
    assert.equal(url.searchParams.get("to"), to);
    return ratesResponse([{
      timestamp: "2026-08-21T13:30:00.000Z",
      open: 6500,
      high: 6501,
      low: 6499,
      close: 6500.5,
      tickVolume: 217,
    }]);
  });
  const candles = await adapter(fetchImpl).getNativeCandles({
    accountId: request.accountId,
    symbol: "US500",
    timeframe: "M1",
    from,
    to,
  });
  assert.equal(candles[0].accountId, request.accountId);
  assert.equal(candles[0].brokerSymbol, brokerSymbol);
  assert.equal(candles[0].volume, 217);
});

test("the account-scoped symbol endpoint is the sole source of the broker name", async () => {
  const adapterInstance = adapter(readOnlyFetch(
    () => ratesResponse(),
    () => symbolsResponse(request.accountId, "US500", "US500.a", ["M1"]),
  ));
  const resolved = await adapterInstance.resolveBrokerSymbol(
    request.accountId,
    "US500",
    "M1",
  );
  assert.equal(resolved.brokerSymbol, "US500.a");
  await assert.rejects(
    adapterInstance.getNativeCandles({
      accountId: request.accountId,
      symbol: "US500",
      timeframe: "M1",
      count: 1,
    }),
    /broker symbol does not match the verified account mapping/,
  );
});

test("symbol mapping must be account-bound, exact and timeframe-capable", async () => {
  const wrongAccount = adapter(readOnlyFetch(
    () => ratesResponse(),
    () => symbolsResponse("another-account"),
  ));
  await assert.rejects(
    wrongAccount.resolveBrokerSymbol(request.accountId, "US500", "M1"),
    /different MT5 account/,
  );

  const noMapping = adapter(readOnlyFetch(
    () => ratesResponse(),
    () => jsonResponse({ accountId: request.accountId, symbols: [] }),
  ));
  await assert.rejects(
    noMapping.resolveBrokerSymbol(request.accountId, "US500", "M1"),
    /no verified broker symbol mapping/,
  );

  const missingTimeframe = adapter(readOnlyFetch(
    () => ratesResponse(),
    () => symbolsResponse(request.accountId, "US500", brokerSymbol, ["M5"]),
  ));
  await assert.rejects(
    missingTimeframe.resolveBrokerSymbol(request.accountId, "US500", "M1"),
    /does not report timeframe "M1"/,
  );
});

test("native M1 reads reject missing rates, empty, malformed and out-of-range data", async () => {
  const missingEndpoint = adapter(readOnlyFetch(
    () => jsonResponse({ error: "not found" }, 404),
  ));
  await assert.rejects(
    missingEndpoint.getM1Candles(request),
    /read endpoint is not available \(HTTP 404\)/,
  );

  const emptyRates = adapter(readOnlyFetch(() => ratesResponse([])));
  await assert.rejects(
    emptyRates.getM1Candles(request),
    /at least one candle/,
  );

  const malformedRates = adapter(readOnlyFetch(() => ratesResponse([{
    timestamp: "2026-08-24T12:00:00.000Z",
    open: 100,
    high: 99,
    low: 98,
    close: 99,
    tickVolume: 0,
  }])));
  await assert.rejects(
    malformedRates.getM1Candles(request),
    /OHLC values are inconsistent/,
  );

  const outsideRange = adapter(readOnlyFetch(() => ratesResponse([{
    timestamp: "2026-08-24T12:03:00.000Z",
    open: 100,
    high: 103,
    low: 99,
    close: 102,
    tickVolume: 150,
  }])));
  await assert.rejects(
    outsideRange.getM1Candles(request),
    /outside the requested range/,
  );
});

test("native reads stop before symbol/rates calls when account binding fails", async () => {
  let symbolOrRatesRequested = false;
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/account") return accountResponse("different-account");
    symbolOrRatesRequested = true;
    return jsonResponse({});
  };
  await assert.rejects(
    adapter(fetchImpl).getM1Candles(request),
    /does not match the connected MT5 account/,
  );
  assert.equal(symbolOrRatesRequested, false);
});