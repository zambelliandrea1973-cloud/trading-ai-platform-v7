import { readFile } from "node:fs/promises";
import { backtest, backtestPortfolio, type Dataset } from "../src/lib/andrea10/backtest";
import { logger } from "../src/lib/logger";

const [file, split] = process.argv.slice(2);
if (!file || !split) throw new Error("Usage: tsx scripts/backtest-andrea10.ts <verified-dataset.json> <UTC-split-date>");
const dataset = JSON.parse(await readFile(file, "utf8")) as Dataset | Dataset[];
const research = Array.isArray(dataset) ? backtestPortfolio(dataset, Date.parse(split)) : backtest(dataset, Date.parse(split));
logger.info({ research }, "ANDREA10 chronological research; not approval to trade");
