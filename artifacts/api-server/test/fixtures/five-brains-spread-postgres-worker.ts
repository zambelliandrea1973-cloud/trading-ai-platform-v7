import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db, fiveBrainsSpreadObservationsTable, pool } from "@workspace/db";
import {
  deriveFiveBrainsSpreadRiskCheck,
  recordAndReadFiveBrainsSpreadHistory,
} from "../../src/lib/fiveBrainsSpreadHistory";

const accountId = "isolated-spread-test-account";
const symbol = "US500";
const firstAt = Date.now() - 21 * 60_000;

try {
  for (let index = 0; index < 20; index += 1) {
    const quoteAt = firstAt + index * 60_000;
    await recordAndReadFiveBrainsSpreadHistory({
      accountId, symbol, now: quoteAt + 10_000,
      quote: { symbol, bid: 100, ask: 100.1, timestamp: new Date(quoteAt).toISOString() },
    });
  }
  const currentAt = firstAt + 20 * 60_000;
  const currentQuote = {
    symbol, bid: 100, ask: 100.2, timestamp: new Date(currentAt).toISOString(),
  };
  const history = await recordAndReadFiveBrainsSpreadHistory({
    accountId, symbol, now: currentAt + 10_000, quote: currentQuote,
  });
  const result = deriveFiveBrainsSpreadRiskCheck({
    now: currentAt + 10_000, accountId, symbol, accountVerified: true, currentQuote, observations: history,
  });
  assert.equal(history.length, 20);
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.value, 2);
  assert.equal(history[0]?.observedAt, new Date(firstAt + 19 * 60_000).toISOString());

  const otherAccount = await recordAndReadFiveBrainsSpreadHistory({
    accountId: "different-account", symbol, now: currentAt + 10_000, quote: currentQuote,
  });
  assert.deepEqual(otherAccount, []);
  const duplicate = await recordAndReadFiveBrainsSpreadHistory({
    accountId, symbol, now: currentAt + 10_000, quote: currentQuote,
  });
  assert.equal(duplicate.length, 20, "duplicate quote timestamps must not increase the sample count");

  console.log("Five Brains spread PostgreSQL checks passed");
} finally {
  await db.delete(fiveBrainsSpreadObservationsTable).where(and(
    eq(fiveBrainsSpreadObservationsTable.accountId, accountId),
    eq(fiveBrainsSpreadObservationsTable.symbol, symbol),
  ));
  await db.delete(fiveBrainsSpreadObservationsTable)
    .where(eq(fiveBrainsSpreadObservationsTable.accountId, "different-account"));
  await pool.end();
}
