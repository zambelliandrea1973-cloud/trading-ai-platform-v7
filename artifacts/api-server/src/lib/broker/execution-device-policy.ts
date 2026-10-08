export interface ExecutionDevice {
  deviceId: string;
  status: string;
  lastSeenAt: Date | null;
}

/** Explicit selection is sticky: no fallback when the selected PC goes offline. */
export function resolveExecutionDevice<T extends ExecutionDevice>(
  devices: T[], selectedId: string | null,
): T | undefined {
  const paired = devices.filter(device => device.status === "paired");
  return selectedId
    ? paired.find(device => device.deviceId === selectedId)
    : paired.length === 1 ? paired[0] : undefined;
}

export function requirePausedExecution(
  run: { enabled: boolean; state: unknown; leaseUntil: Date | null } | undefined,
  unresolvedOrders: boolean,
  commandsInFlight: boolean,
  now = new Date(),
) {
  const phase = (run?.state as { phase?: string } | undefined)?.phase;
  if (run && (run.enabled || phase !== "PAUSED" ||
    (run.leaseUntil && run.leaseUntil > now))) {
    throw new Error("Metti BERTO in pausa e attendi la conferma PAUSED prima di cambiare PC.");
  }
  if (unresolvedOrders || commandsInFlight) {
    throw new Error("Passaggio bloccato: operazioni o comandi broker ancora da riconciliare.");
  }
}

export function requireOnlineDemoDevice(
  device: ExecutionDevice,
  account: { accountEnvironment?: string; accountIdentityVerified?: boolean; terminalType?: string; externalAccountId?: string },
  now = new Date(),
) {
  if (!device.lastSeenAt || now.getTime() - device.lastSeenAt.getTime() > 30_000 ||
      device.lastSeenAt.getTime() > now.getTime() + 5_000) {
    throw new Error("Il PC scelto non è online: avvia MT5 DEMO e il bridge su quel PC.");
  }
  if (account.accountEnvironment !== "DEMO" || account.accountIdentityVerified !== true ||
      account.terminalType !== "MT5" || !account.externalAccountId) {
    throw new Error("Il PC scelto deve essere collegato a un conto MT5 DEMO verificato. LIVE non abilitato.");
  }
}

export function requireFlatNativeState(value: unknown, accountId: string, now = new Date()) {
  const native = value as { accountId?: string; environment?: string; observedAt?: string;
    orders?: unknown[]; positions?: unknown[] } | null;
  if (native?.accountId !== accountId || native.environment !== "DEMO" ||
      !native.observedAt || !Number.isFinite(Date.parse(native.observedAt)) ||
      Math.abs(now.getTime() - Date.parse(native.observedAt)) > 15_000 ||
      !Array.isArray(native.orders) || !Array.isArray(native.positions) ||
      native.orders.length || native.positions.length) {
    throw new Error("Passaggio bloccato: lo stato nativo non conferma il conto DEMO senza ordini e posizioni BERTO.");
  }
}
