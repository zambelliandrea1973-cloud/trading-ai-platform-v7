import { eq } from "drizzle-orm";
import { db, bertoDemoRunsTable, bertoSimulationsTable, andrea10RunsTable, andrea10PaperRunsTable } from "@workspace/db";
import type { BotOperations, BotOperationInput, BotOperationReceipt } from "@workspace/api-zod";
import { BOT_DEFINITIONS, botDefinition } from "./bot-registry";
import { botChannelActions, projectBotChannel } from "./bot-operational-state";
import { controlSimulation } from "./berto-simulation-service";
import { controlAndrea9 } from "./andrea9-service";
import { control as controlAndrea10, paperService } from "./andrea10/service";
import { startBertoDemo, stopBertoDemo } from "./berto-demo-runtime";
import { checkBertoMt4Report } from "./berto-mt4-service";
import type { BertoProfileId } from "./berto-profiles";

export async function getBotOperations(user: string): Promise<BotOperations> {
  // No broker commands or enrollment on GET. Every table is owner-filtered.
  const [native, paper, andreaNative, andreaPaper] = await Promise.all([
    db.select().from(bertoDemoRunsTable).where(eq(bertoDemoRunsTable.userId, user)),
    db.select().from(bertoSimulationsTable).where(eq(bertoSimulationsTable.userId, user)),
    db.select().from(andrea10RunsTable).where(eq(andrea10RunsTable.userId, user)),
    db.select().from(andrea10PaperRunsTable).where(eq(andrea10PaperRunsTable.userId, user)),
  ]);
  const now = Date.now();
  return { checkedAt: new Date(now).toISOString(), liveEnabled: false, bots: BOT_DEFINITIONS.map(bot => ({
    id: bot.id, name: bot.name, terminal: bot.terminal, paperStrategyId: bot.paperStrategyId,
    nativeStrategyId: bot.nativeStrategyId, nativeIntegration: bot.nativeIntegration,
    channels: [
      projectBotChannel(bot, "DEMO", bot.family === "ANDREA10" ? andreaNative[0]
        : native.find(row => row.strategyId === bot.nativeStrategyId), now),
      projectBotChannel(bot, "PAPER", bot.family === "ANDREA10" ? andreaPaper[0]
        : paper.find(row => row.strategyId === bot.paperStrategyId), now),
    ],
  })) };
}

export const operationHandlers = {
  simulation: controlSimulation, andrea9: controlAndrea9,
  andrea10: controlAndrea10, andrea10Paper: paperService.control,
  startDemo: startBertoDemo, pauseDemo: stopBertoDemo, verifyMt4: checkBertoMt4Report,
};

/** A single explicit dispatcher; preserves the existing engines' safety gates. */
export async function controlBotOperation(user: string, id: string, channel: "DEMO" | "PAPER",
  input: BotOperationInput, handlers = operationHandlers): Promise<BotOperationReceipt> {
  const bot = botDefinition(id);
  if (!bot || !botChannelActions(bot, channel).includes(input.action)) {
    throw new Error("Comando non supportato per il bot e il canale selezionati.");
  }
  if (input.deviceId !== undefined || (input.confirmDemo !== undefined &&
    !(channel === "DEMO" && input.action === "start"))) {
    throw new Error("Parametri incompatibili con il comando; nessun cambio di PC implicito.");
  }
  if (channel === "DEMO" && input.action === "start" && input.confirmDemo !== true) {
    throw new Error("Conferma esplicita DEMO richiesta.");
  }
  const receipt: BotOperationReceipt = { botId: id, channel, action: input.action, accepted: true };
  if (channel === "DEMO") {
    if (bot.nativeIntegration === "EXTERNAL") {
      if (bot.nativeStrategyId !== "BERTO_VARIANT_10_MT4" && bot.nativeStrategyId !== "BERTO_VARIANT_11_MT4") {
        throw new Error("Attribuzione MT4 non definita.");
      }
      receipt.verification = await handlers.verifyMt4(user, bot.nativeStrategyId);
    } else if (bot.family === "ANDREA10") {
      await handlers.andrea10(user, { mode: input.action === "start" ? "DEMO" : "OFF",
        ...(input.action === "start" ? { confirmDemo: true } : {}) });
    } else {
      await (input.action === "start" ? handlers.startDemo : handlers.pauseDemo)(user, bot.nativeStrategyId as BertoProfileId);
    }
  } else if (bot.family === "ANDREA10") {
    await handlers.andrea10Paper(user, { mode: input.action === "start" ? "SIMULATION" : "OFF" });
  } else if (bot.family === "ANDREA9") {
    await handlers.andrea9(user, { action: input.action as "start" | "pause" | "close" });
  } else {
    await handlers.simulation(user, bot.paperStrategyId, { action: input.action as "start" | "pause" | "close" });
  }
  return receipt;
}
