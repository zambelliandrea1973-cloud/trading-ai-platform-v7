import { replayPortfolio } from "./portfolio-backtest";
import type { Dataset } from "./historical-types";
export type { Dataset, HistoricalQuote, FinancingEvent } from "./historical-types";

/** Compatibility entry point for single-instrument research, not a portfolio claim. */
export function backtest(dataset: Dataset, splitAt: number, initialCapital = 5000) {
  return replayPortfolio([dataset], splitAt, initialCapital, false);
}
export function backtestPortfolio(datasets: Dataset[], splitAt: number, initialCapital = 5000) {
  return replayPortfolio(datasets, splitAt, initialCapital, true);
}
