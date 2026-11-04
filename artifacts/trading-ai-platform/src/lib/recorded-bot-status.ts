const phaseKeys = {
  WAIT_DATA: "bsp.fiveBrainsPaperWaitData",
  WAIT_SIGNAL: "bsp.fiveBrainsPaperWaitSignal",
  WAIT_REFRESH: "bvp.phase.WAIT_REFRESH",
  WAIT_RISK: "bsp.fiveBrainsPaperWaitRisk",
  POSITION_OPEN: "bsp.fiveBrainsPaperOpen",
  OPEN_POSITION: "bsp.fiveBrainsPaperOpen",
  NOT_STARTED: "bvp.phase.NOT_STARTED",
  READY_DEMO: "bvp.phase.READY_DEMO",
  WAIT_MAPPING: "bvp.phase.WAIT_MAPPING",
  WAIT_QUOTE: "bvp.phase.WAIT_QUOTE",
  WAIT_SESSION: "bvp.phase.WAIT_SESSION",
  WAIT_FIRST_CANDLE: "bvp.phase.WAIT_FIRST_CANDLE",
  MONITORING: "bvp.phase.MONITORING",
  PAUSING: "bvp.phase.PAUSING",
  RECONCILING: "bvp.phase.RECONCILING",
  PAUSED: "bvp.phase.PAUSED",
} as const;

export function recordedBotPhaseKey(phase?: string | null) {
  if (!phase) return "botData.noCycle" as const;
  return Object.hasOwn(phaseKeys, phase) ? phaseKeys[phase as keyof typeof phaseKeys] : null;
}
