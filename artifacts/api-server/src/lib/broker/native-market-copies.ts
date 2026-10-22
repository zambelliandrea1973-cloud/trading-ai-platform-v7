/** Passive copies for paper readers only. Native execution never reads this cache. */
export function createNativeMarketCopies(now = () => Date.now()) {
  const copies = new Map<string, { receivedAt: number; market: Record<string, unknown> }>();
  function capture(deviceId: string, raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const value = raw as Record<string, unknown>;
    if (value.environment !== "DEMO" ||
      (value.strategyId !== undefined && value.strategyId !== "BERTO_GOLDEN_SETUP") ||
      typeof value.accountId !== "string" || typeof value.currency !== "string" ||
      typeof value.brokerSymbol !== "string" || typeof value.observedAt !== "string" ||
      !Number.isFinite(Date.parse(value.observedAt))) return;
    const quote = value.quote as Record<string, unknown> | undefined;
    const contract = value.contract as Record<string, unknown> | undefined;
    if (!quote || !contract || ![quote.bid, quote.ask, quote.time, contract.minimumLot,
      contract.maximumLot, contract.lotStep, contract.pointValuePerLot]
      .every(v => typeof v === "number" && Number.isFinite(v) && v > 0)) return;
    const old = copies.get(deviceId);
    if (old && Date.parse(old.market.observedAt as string) > Date.parse(value.observedAt)) return;
    // Deliberately omit orders, positions, history, balances and personal data.
    copies.set(deviceId, { receivedAt: now(), market: {
      strategyId: "BERTO_GOLDEN_SETUP", accountId: value.accountId, environment: value.environment,
      currency: value.currency, brokerSymbol: value.brokerSymbol, observedAt: value.observedAt,
      quote: { bid: quote.bid, ask: quote.ask, time: quote.time },
      contract: { minimumLot: contract.minimumLot, maximumLot: contract.maximumLot,
        lotStep: contract.lotStep, pointValuePerLot: contract.pointValuePerLot },
    } });
    if (copies.size > 128) for (const [key, item] of copies) {
      if (now() - item.receivedAt > 1000) copies.delete(key);
    }
  }
  function read(deviceId: string, accountId: string, currency: string) {
    const copy = copies.get(deviceId);
    if (!copy || now() - copy.receivedAt > 1000 ||
      copy.market.accountId !== accountId || copy.market.currency !== currency) return undefined;
    return structuredClone(copy.market);
  }
  return { capture, read };
}

export const nativeMarketCopies = createNativeMarketCopies();
