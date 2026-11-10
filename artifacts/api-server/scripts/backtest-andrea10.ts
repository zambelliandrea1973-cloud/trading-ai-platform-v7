import { readFile } from "node:fs/promises";
import { backtest, type Dataset } from "../src/lib/andrea10/backtest";
import { logger } from "../src/lib/logger";

const [file, split] = process.argv.slice(2);
if (!file || !split) throw new Error("Usage: tsx scripts/backtest-andrea10.ts <verified-dataset.json> <UTC-split-date>");
const dataset = JSON.parse(await readFile(file, "utf8")) as Dataset;
logger.info({ research: backtest(dataset, Date.parse(split)) }, "ANDREA10 chronological research; not approval to trade");
