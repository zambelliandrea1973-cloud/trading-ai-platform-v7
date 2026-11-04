import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test from "node:test";
import express from "express";
import { installRequestBodyParsers } from "../src/middlewares/requestBodyParsers";

test("real application parsers accept bridge histories without raising unrelated limits", async (t) => {
  const app = express();
  installRequestBodyParsers(app);
  app.post([
    "/api/broker/mt5/outbound/market-feed",
    "/api/broker/mt5/outbound/result",
    "/api/broker/mt5/outbound/poll",
    "/api/unrelated",
  ], (req, res) => {
    res.json({ bytes: Buffer.byteLength(JSON.stringify(req.body), "utf8") });
  });
  app.use((error: { status?: number }, _req: express.Request,
    res: express.Response, _next: express.NextFunction) => {
    res.status(error.status ?? 500).json({ error: "Request rejected" });
  });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const bodyAt = (bytes: number) => {
    const envelope = { deviceId: "fixture", samples: [], history: "" };
    envelope.history = "x".repeat(bytes - Buffer.byteLength(JSON.stringify(envelope)));
    return JSON.stringify(envelope);
  };
  const post = (path: string, body: string) => fetch(`${origin}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body,
  });
  try {
    await t.test("maximum client broadcast reaches the route instead of returning 413", async () => {
      const body = bodyAt(1_500_000);
      assert.equal(Buffer.byteLength(body), 1_500_000);
      const response = await post("/api/broker/mt5/outbound/market-feed", body);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { bytes: 1_500_000 });
    });
    await t.test("native command results retain their larger allowance", async () => {
      const response = await post("/api/broker/mt5/outbound/result", bodyAt(1_500_000));
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    });
    await t.test("oversized broadcasts remain bounded", async () => {
      const response = await post("/api/broker/mt5/outbound/market-feed", bodyAt(2 * 1024 * 1024 + 1));
      assert.equal(response.status, 413);
      await response.arrayBuffer();
    });
    await t.test("poll and unrelated routes retain the default JSON limit", async () => {
      for (const path of ["/api/broker/mt5/outbound/poll", "/api/unrelated"]) {
        const response = await post(path, bodyAt(110_000));
        assert.equal(response.status, 413, path);
        await response.arrayBuffer();
      }
    });
    await t.test("malformed broadcast JSON is still rejected", async () => {
      const response = await post("/api/broker/mt5/outbound/market-feed", '{"samples":');
      assert.equal(response.status, 400);
      await response.arrayBuffer();
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
