export const FIVE_BRAINS_MARKETS = ["US500", "NASDAQ"] as const;
export type FiveBrainsMarket = typeof FIVE_BRAINS_MARKETS[number];

/** Legacy Five Brains books were exclusively US500. Unknown identities never default to it. */
export function fiveBrainsMarket(symbol?: string): FiveBrainsMarket {
  if (symbol === undefined || symbol === "US500") return "US500";
  if (symbol === "NASDAQ" || symbol === "USTECH" || symbol === "NAS100") return "NASDAQ";
  throw new Error("WAIT_MAPPING: mercato Five Brains non riconosciuto.");
}

export function selectFiveBrainsMarket(state: {
  position?: { symbol?: string } | null; runtime?: { scanNextSymbol?: unknown };
}): FiveBrainsMarket {
  if (state.position) return fiveBrainsMarket(state.position.symbol);
  return state.runtime?.scanNextSymbol === "NASDAQ" ? "NASDAQ" : "US500";
}

export const fiveBrainsBrainSymbol = (symbol: FiveBrainsMarket) => symbol === "NASDAQ" ? "NAS100" : "US500";
