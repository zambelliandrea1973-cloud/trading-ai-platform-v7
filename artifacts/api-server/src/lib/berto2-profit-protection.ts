/** Persisted on new BERTO 2 positions only. Never retrofit a legacy position. */
export type Berto2ProfitProtection = {
  version: 1;
  activated: boolean;
  peakNetProfit: number;
  protectedNetProfit: number;
  stopPrice?: number;
};

export function newBerto2ProfitProtection(): Berto2ProfitProtection {
  return { version: 1, activated: false, peakNetProfit: 0, protectedNetProfit: 0 };
}

type Position = {
  side: "buy" | "sell"; entry: number; stop: number; volume: number;
  value: number; riskAmount: number; profitProtection?: Berto2ProfitProtection;
};
const round = (n: number) => Number(n.toFixed(8));

/** Both prices are executable-side prices: bid for a LONG, ask for a SHORT.
 * Candle callers must check the PREVIOUS stop first; no invented intrabar path.
 * Entry slippage is already in entry; reserve exit slippage and both commissions.
 */
export function protectBerto2Profit(p: Position, favorablePrice: number,
  commissionPerLot: number, exitSlippage: number) {
  const protection = p.profitProtection;
  if (!protection) return;
  if (protection.version !== 1 || !Number.isFinite(p.riskAmount) || p.riskAmount <= 0 ||
    typeof protection.activated !== "boolean" ||
    !Number.isFinite(protection.peakNetProfit) || protection.peakNetProfit < 0 ||
    !Number.isFinite(protection.protectedNetProfit) || protection.protectedNetProfit < 0 ||
    !Number.isFinite(favorablePrice) || favorablePrice <= 0 ||
    !Number.isFinite(commissionPerLot) || commissionPerLot < 0 ||
    !Number.isFinite(exitSlippage) || exitSlippage < 0) {
    throw new Error("Protezione profitto BERTO 2 non verificata.");
  }
  const sign = p.side === "buy" ? 1 : -1, units = p.volume * p.value;
  if (!Number.isFinite(units) || units <= 0) throw new Error("Valore della posizione BERTO 2 non verificato.");
  const costs = p.volume * commissionPerLot * 2;
  const net = round(((favorablePrice - p.entry) * sign - exitSlippage) * units - costs);
  protection.peakNetProfit = Math.max(protection.peakNetProfit, net);
  if (protection.peakNetProfit >= round(p.riskAmount)) protection.activated = true;
  if (!protection.activated) return;
  protection.protectedNetProfit = Math.max(protection.protectedNetProfit, round(protection.peakNetProfit * 0.5));
  const target = round(p.entry + sign * ((protection.protectedNetProfit + costs) / units + exitSlippage));
  if ((target - p.stop) * sign > 1e-8) {
    p.stop = target;
    protection.stopPrice = target;
  }
}
