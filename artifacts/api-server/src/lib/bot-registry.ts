/**
 * One terminal per strategy, shared by its broker DEMO and PAPER channels.
 * Register new bots here; engines retain their own approved trading rules.
 * EXTERNAL means read-only integration, never permission to dispatch EA orders.
 */
export const BOT_DEFINITIONS = [
  { id: "BERTO_1", name: "BERTO 1", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_GOLDEN_SETUP_PAPER", nativeStrategyId: "BERTO_GOLDEN_SETUP", nativeIntegration: "ENGINE" },
  { id: "BERTO_2", name: "BERTO 2", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_VARIANT_2", nativeStrategyId: "BERTO_VARIANT_2", nativeIntegration: "ENGINE" },
  { id: "BERTO_3", name: "BERTO 3", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_DAX_0910", nativeStrategyId: "BERTO_DAX_0910_DEMO", nativeIntegration: "ENGINE" },
  { id: "BERTO_4", name: "BERTO 4", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_FADE_QQQ", nativeStrategyId: null, nativeIntegration: "NONE" },
  { id: "BERTO_5", name: "BERTO 5", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_GBPUSD_ASIA", nativeStrategyId: null, nativeIntegration: "NONE" },
  { id: "BERTO_6", name: "BERTO 6", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_NASDAQ_ASIA", nativeStrategyId: null, nativeIntegration: "NONE" },
  { id: "BERTO_7", name: "BERTO 7", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_STRADDLE_QQQ", nativeStrategyId: null, nativeIntegration: "NONE" },
  { id: "BERTO_8", name: "BERTO 8", family: "BERTO", terminal: "MT5", paperStrategyId: "BERTO_USDJPY_ASIA", nativeStrategyId: null, nativeIntegration: "NONE" },
  { id: "BERTO_10", name: "BERTO 10", family: "BERTO", terminal: "MT4", paperStrategyId: "BERTO_VARIANT_10", nativeStrategyId: "BERTO_VARIANT_10_MT4", nativeIntegration: "EXTERNAL" },
  { id: "BERTO_11", name: "BERTO 11", family: "BERTO", terminal: "MT4", paperStrategyId: "BERTO_VARIANT_11", nativeStrategyId: "BERTO_VARIANT_11_MT4", nativeIntegration: "EXTERNAL" },
  { id: "ANDREA9", name: "ANDREA9", family: "ANDREA9", terminal: "MT5", paperStrategyId: "STATISTICAL_MEAN_REVERSION_V1", nativeStrategyId: null, nativeIntegration: "NONE" },
  { id: "ANDREA10", name: "ANDREA10", family: "ANDREA10", terminal: "MT5", paperStrategyId: "ANDREA10_PAPER", nativeStrategyId: "ANDREA10", nativeIntegration: "ENGINE" },
  { id: "FIVE_BRAINS", name: "5 Cervelli", family: "FIVE_BRAINS", terminal: "MT5", paperStrategyId: "FIVE_BRAINS_PAPER", nativeStrategyId: null, nativeIntegration: "NONE" },
] as const;

export type BotDefinition = typeof BOT_DEFINITIONS[number];
export type BotTerminal = BotDefinition["terminal"];
export const MT4_PAPER_DEVICE = "MT4_READONLY_BRIDGE:";
export const BERTO_PAPER_IDS = BOT_DEFINITIONS.filter(b => b.family === "BERTO").map(b => b.paperStrategyId);
export const paperBot = (strategyId: string) => BOT_DEFINITIONS.find(b => b.paperStrategyId === strategyId);
export const botDefinition = (botId: string) => BOT_DEFINITIONS.find(b => b.id === botId);

export function assignedPaperTerminal(strategyId: string): BotTerminal {
  const bot = paperBot(strategyId);
  if (!bot) throw new Error("Bot non registrato: nessuna sorgente predefinita.");
  return bot.terminal;
}

export function recordedPaperTerminal(deviceId: string): BotTerminal {
  return deviceId.startsWith(MT4_PAPER_DEVICE) ? "MT4" : "MT5";
}

/** Legacy MT5 exposure is managed on its original source, with NO new entries. */
export function paperSourcePolicy(strategyId: string, deviceId: string, positions: readonly unknown[]) {
  const expected = assignedPaperTerminal(strategyId);
  const actual = recordedPaperTerminal(deviceId);
  const aligned = expected === actual;
  return { expected, actual, aligned, manageLegacyExposure: !aligned && positions.length > 0, allowEntries: aligned };
}
