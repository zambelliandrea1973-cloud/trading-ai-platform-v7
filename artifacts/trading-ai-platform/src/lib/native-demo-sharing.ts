/** Mirrors the server's sole BERTO coexistence exception, not a general permission.
 * Native broker-symbol, order and position checks still run server-side on start. */
export function bertoMayShareDemo(
  a: { strategyId: string; deviceId: string | null; accountId: string | null; symbol?: string },
  b: { strategyId: string; deviceId: string | null; accountId: string | null; symbol?: string },
) {
  const pair = new Set([a.strategyId, b.strategyId]);
  return pair.size === 2 && pair.has("BERTO_GOLDEN_SETUP") && pair.has("BERTO_DAX_0910_DEMO") &&
    !!a.deviceId && a.deviceId === b.deviceId && !!a.accountId && a.accountId === b.accountId &&
    !!a.symbol && !!b.symbol && a.symbol !== b.symbol;
}
