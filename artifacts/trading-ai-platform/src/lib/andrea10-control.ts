import type { Andrea10Control } from "@workspace/api-client-react";

/** Shared by the actual confirmation handler and its regression tests.
 * Blank costs must never become Number('') === 0; DEMO needs them too.
 */
export function buildAndrea10Control(mode: Andrea10Control["mode"], acknowledged: boolean,
  demoAllowed: boolean, commission: string, slippage: string): Andrea10Control {
  if (!acknowledged) throw new Error("EXPLICIT_CONFIRMATION_REQUIRED");
  if (mode === "OFF") return { mode };
  if (mode === "DEMO" && !demoAllowed) throw new Error("DEMO_NOT_RELEASED");
  const c = commission.trim() === "" ? NaN : Number(commission);
  const s = slippage.trim() === "" ? NaN : Number(slippage);
  if (![c, s].every(v => Number.isFinite(v) && v >= 0 && v <= 100))
    throw new Error("EXPLICIT_COST_MODEL_REQUIRED");
  return { mode, commissionPerLot: c, slippagePoints: s, ...(mode === "DEMO" ? { confirmDemo: true } : {}) };
}
