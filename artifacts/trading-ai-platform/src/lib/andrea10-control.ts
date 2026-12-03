import type { Andrea10Control } from "@workspace/api-client-react";

/** Deliberate DEMO experiment reserves, NOT verified broker tariffs or measured
 * execution slippage. Actual bid/ask spread and native deal costs remain separate.
 * Never change an already-open position's stored cost model with these defaults.
 */
export const ANDREA10_INITIAL_COSTS = {
  commissionPerLot: 5,
  slippagePoints: 2,
} as const;

export function readAndrea10Costs(commission: string, slippage: string) {
  const c = commission.trim() === "" ? NaN : Number(commission);
  const s = slippage.trim() === "" ? NaN : Number(slippage);
  const valid = (value: number) => Number.isFinite(value) && value >= 0 && value <= 100;
  return { commission: c, slippage: s, valid: valid(c) && valid(s),
    invalidField: !valid(c) ? "commission" : !valid(s) ? "slippage" : null };
}

/** Shared by the actual confirmation handler and its regression tests.
 * Blank costs must never become Number('') === 0; DEMO needs them too.
 */
export function buildAndrea10Control(mode: Andrea10Control["mode"], acknowledged: boolean,
  demoAllowed: boolean, commission: string, slippage: string): Andrea10Control {
  if (!acknowledged) throw new Error("EXPLICIT_CONFIRMATION_REQUIRED");
  if (mode === "OFF") return { mode };
  if (mode === "DEMO" && !demoAllowed) throw new Error("DEMO_NOT_RELEASED");
  const costs = readAndrea10Costs(commission, slippage);
  if (!costs.valid) throw new Error("EXPLICIT_COST_MODEL_REQUIRED");
  return { mode, commissionPerLot: costs.commission, slippagePoints: costs.slippage, ...(mode === "DEMO" ? { confirmDemo: true } : {}) };
}

/** Internal PAPER starts are not broker orders and use the visible cost model. */
export function buildAndrea10PaperControl(commission: string, slippage: string): Andrea10Control {
  const costs = readAndrea10Costs(commission, slippage);
  if (!costs.valid) throw new Error("EXPLICIT_COST_MODEL_REQUIRED");
  return { mode: "SIMULATION", commissionPerLot: costs.commission, slippagePoints: costs.slippage };
}
