import { createHash } from "node:crypto";
import type { PaperBook } from "./berto-paper-engine";
import { paperSourcePolicy } from "./bot-registry";

/** A flat, owner-triggered cutover, not a relabeling of historical trades. */
export function transitionPaperSource(input: {
  strategyId: string; deviceId: string; accountId: string; currency: string;
  targetCurrency: string; enabled: boolean; action: string; book: PaperBook; at: string;
}): PaperBook {
  const policy = paperSourcePolicy(input.strategyId, input.deviceId, input.book.positions);
  if (policy.aligned) return input.book;
  if (input.strategyId !== "BERTO_VARIANT_10" || policy.actual !== "MT5" || policy.expected !== "MT4") {
    throw new Error("WAIT_MAPPING: cambio di sorgente non autorizzato per questo bot.");
  }
  if (input.action !== "start" || input.enabled || input.book.positions.length ||
    input.book.manualCloseRequestedAt) {
    throw new Error("WAIT_MAPPING: sospendi BERTO10, chiudi le sue posizioni sulla sorgente originale, poi avvialo su MT4.");
  }
  if (input.currency !== input.targetCurrency) {
    throw new Error("WAIT_MAPPING: valute diverse; nessuna conversione automatica del capitale o dello storico.");
  }
  const { sourceTransitions = [], ...previousBook } = input.book;
  return {
    // Keep consumed setups, daily loss stops and rotation counters. Resetting
    // these on a feed change would authorize extra entries or more risk.
    ...structuredClone(input.book),
    sourceTransitions: [...sourceTransitions, {
      at: input.at, fromTerminal: "MT5", toTerminal: "MT4",
      previousAccountFingerprint: createHash("sha256").update(input.accountId).digest("hex").slice(0, 16),
      previousDeviceId: input.deviceId, previousBook: structuredClone(previousBook),
    }],
  };
}
