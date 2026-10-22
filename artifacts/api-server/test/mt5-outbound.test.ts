import assert from "node:assert/strict";
import test from "node:test";
import {
  Mt5OutboundService,
  OutboundRequestError,
  type Mt5OutboundStore,
} from "../src/lib/broker/outbound-store";
import {
  hashSecret,
  type OutboundCommand,
  type OutboundDeviceStatus,
} from "../src/lib/broker/outbound-contract";
import type {
  OutboundCommandRecord,
  OutboundDeviceRecord,
} from "../src/lib/broker/outbound-store";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";
import {
  BrokerUnavailableError,
  type BrokerAuditEvent,
} from "../src/lib/broker/contract";
import {
  BridgeAuditStore,
  type BridgeAuditRepository,
  type BrokerDataStatusSnapshot,
} from "../src/lib/broker/audit-store";

const initialTime = new Date("2026-08-24T12:00:00.000Z");

class MemoryOutboundStore implements Mt5OutboundStore {
  readonly pairings = new Map<string, {
    owner: string;
    hash: string;
    expiresAt: Date;
    consumedAt: Date | null;
    displayName?: string | null;
  }>();
  readonly devices = new Map<string, OutboundDeviceRecord>();
  readonly commands = new Map<string, OutboundCommandRecord>();
  private nextCommand = 0;

  async createPairing(owner: string, hash: string, expiresAt: Date, now: Date, displayName?: string | null) {
    const old = this.pairings.get(owner);
    if (old && old.consumedAt === null && old.expiresAt > now) return false;
    this.pairings.set(owner, { owner, hash, expiresAt, consumedAt: null, displayName });
    return true;
  }

  async listDevices(owner: string): Promise<OutboundDeviceStatus[]> {
    return [...this.devices.values()]
      .filter((device) => device.clerkUserId === owner)
      .map(({ deviceId, status, pairedAt, lastSeenAt, lastAccountId, displayName }) => ({
        deviceId, status, pairedAt, lastSeenAt, lastAccountId, displayName,
      }));
  }

  async enrollDevice(
    codeHash: string,
    device: { id: string; tokenHash: string; pairedAt: Date },
    now: Date,
  ) {
    const pairing = [...this.pairings.values()].find(
      (candidate) => candidate.hash === codeHash &&
        candidate.consumedAt === null && candidate.expiresAt > now,
    );
    if (!pairing) return undefined;
    pairing.consumedAt = now;
    const enrolled = {
      deviceId: device.id,
      clerkUserId: pairing.owner,
      tokenHash: device.tokenHash,
      status: "paired",
      pairedAt: device.pairedAt,
      lastSeenAt: null,
      lastAccountId: null,
      displayName: pairing.displayName,
    };
    this.devices.set(enrolled.deviceId, enrolled);
    return enrolled;
  }

  async getDevice(id: string) {
    return this.devices.get(id);
  }

  async enqueue(
    deviceId: string,
    path: string,
    expiresAt: Date,
    now: Date,
  ): Promise<OutboundCommand> {
    const device = this.devices.get(deviceId);
    if (!device || device.status !== "paired") {
      throw new Error("Configured outbound MT5 device is not paired.");
    }
    const command = {
      id: `command-${++this.nextCommand}`,
      deviceId,
      path,
      status: "queued" as const,
      expiresAt,
    };
    this.commands.set(command.id, command);
    return command;
  }

  async claimNext(deviceId: string, now: Date) {
    const command = [...this.commands.values()].find(
      (candidate) => candidate.deviceId === deviceId && candidate.status === "queued",
    );
    if (!command) return undefined;
    if (command.expiresAt <= now) {
      command.status = "expired";
      return undefined;
    }
    command.status = "claimed";
    return { id: command.id, path: command.path, expiresAt: command.expiresAt };
  }

  async complete(
    deviceId: string,
    commandId: string,
    statusCode: number,
    body: unknown,
    now: Date,
  ): Promise<"completed" | "expired" | "not-claimed" | "account-changed"> {
    const command = this.commands.get(commandId);
    if (!command || command.deviceId !== deviceId) {
      return "not-claimed";
    }
    if (command.expiresAt <= now) return "expired";
    if (command.status !== "claimed") return "not-claimed";
    if (
      command.path.split("?")[0] === "account" &&
      statusCode >= 200 &&
      statusCode < 300 &&
      body &&
      typeof body === "object" &&
      !Array.isArray(body)
    ) {
      const account = (body as { account?: { externalAccountId?: unknown } }).account;
      const externalAccountId = account?.externalAccountId;
      if (typeof externalAccountId === "string" && externalAccountId.length > 0) {
        const device = this.devices.get(deviceId);
        if (device?.lastAccountId && device.lastAccountId !== externalAccountId) {
          return "account-changed";
        }
        if (device) device.lastAccountId = externalAccountId;
      }
    }
    command.status = "completed";
    command.statusCode = statusCode;
    command.body = body;
    return "completed";
  }

  async getCommand(id: string) {
    return this.commands.get(id);
  }

  async expireCommand(id: string, now: Date) {
    const command = this.commands.get(id);
    if (command && command.status !== "completed") {
      command.status = "expired";
      command.expiresAt = now;
    }
  }
}

function fixedTimeService(store: MemoryOutboundStore, now: () => Date) {
  return new Mt5OutboundService(store, now, async () => {});
}

test("a recognizable name belongs to its pairing and survives device enrollment and listing", async () => {
  const store = new MemoryOutboundStore();
  const service = new Mt5OutboundService(store, () => initialTime);
  const home = await service.createPairing("owner-a", " Portatile casa ");
  const homeDevice = await service.enroll(home.pairingCode);
  const work = await service.createPairing("owner-a", "PC lavoro");
  const workDevice = await service.enroll(work.pairingCode);
  assert.equal((await store.getDevice(homeDevice.deviceId))?.displayName, "Portatile casa");
  assert.equal((await store.getDevice(workDevice.deviceId))?.displayName, "PC lavoro");
  assert.deepEqual((await service.listDevices("owner-a")).map(d => d.displayName), ["Portatile casa", "PC lavoro"]);
  assert.equal((await store.getDevice(homeDevice.deviceId))?.status, "paired");
  assert.equal((await service.listDevices("other-owner")).length, 0);
});

test("invalid PC names never create or replace an active pairing", async () => {
  const store = new MemoryOutboundStore();
  const service = new Mt5OutboundService(store, () => initialTime);
  for (const name of ["", "   ", "a".repeat(61), "PC\nlavoro", "PC\u0000casa"]) {
    await assert.rejects(service.createPairing("owner-a", name), (error: unknown) =>
      error instanceof OutboundRequestError && error.statusCode === 400);
  }
  assert.equal(store.pairings.size, 0);
  const valid = await service.createPairing("owner-a", "PC lavoro");
  await assert.rejects(service.createPairing("owner-a", "   "));
  const enrolled = await service.enroll(valid.pairingCode);
  assert.equal((await store.getDevice(enrolled.deviceId))?.displayName, "PC lavoro");
});

test("pairing is owner-scoped, single-use, and never persists plaintext codes", async () => {
  const store = new MemoryOutboundStore();
  const service = fixedTimeService(store, () => initialTime);
  const pairing = await service.createPairing("owner-a");
  assert.equal(pairing.pairingCode.length, 43);
  assert.equal(store.pairings.get("owner-a")?.hash, hashSecret(pairing.pairingCode));
  assert.equal(store.pairings.get("owner-a")?.hash.includes(pairing.pairingCode), false);
  await assert.rejects(service.createPairing("owner-a"), (error: unknown) =>
    error instanceof OutboundRequestError && error.statusCode === 429,
  );

  const device = await service.enroll(pairing.pairingCode);
  assert.equal(device.token.length, 43);
  assert.equal(store.devices.get(device.deviceId)?.tokenHash, hashSecret(device.token));
  assert.equal((await service.listDevices("owner-a")).length, 1);
  assert.equal((await service.listDevices("owner-b")).length, 0);
  await assert.rejects(service.enroll(pairing.pairingCode), /invalid, expired, or already used/i);
});

test("wrong and expired pairing codes and absent or wrong device tokens fail closed", async () => {
  const store = new MemoryOutboundStore();
  let now = initialTime;
  const service = fixedTimeService(store, () => now);
  const pairing = await service.createPairing("owner-a");
  await assert.rejects(service.enroll("wrong-code"), (error: unknown) =>
    error instanceof OutboundRequestError && error.statusCode === 401,
  );
  now = new Date(initialTime.getTime() + 10 * 60 * 1_000);
  await assert.rejects(service.enroll(pairing.pairingCode), (error: unknown) =>
    error instanceof OutboundRequestError && error.statusCode === 401,
  );

  const live = await service.createPairing("owner-b");
  const device = await service.enroll(live.pairingCode);
  await assert.rejects(service.authenticateDevice(device.deviceId, undefined), (error: unknown) =>
    error instanceof OutboundRequestError && error.statusCode === 401,
  );
  await assert.rejects(service.authenticateDevice(device.deviceId, "wrong-token"), (error: unknown) =>
    error instanceof OutboundRequestError && error.statusCode === 401,
  );
});

test("commands reject execution paths, bind results to the claiming device, and prevent replay", async () => {
  const store = new MemoryOutboundStore();
  const service = fixedTimeService(store, () => initialTime);
  const first = await service.createPairing("owner-a");
  const device = await service.enroll(first.pairingCode);
  const other = await service.createPairing("owner-b");
  const secondDevice = await service.enroll(other.pairingCode);

  await assert.rejects(service.request(device.deviceId, "orders", 100), /not an allowed read endpoint/);
  await assert.rejects(service.request(device.deviceId, "demo/orders", 100), /not an allowed read endpoint/);
  const queued = await store.enqueue(device.deviceId, "account", new Date(initialTime.getTime() + 15_000), initialTime);
  const claimed = await service.poll(device.deviceId);
  assert.equal(claimed.commands[0]?.id, queued.id);
  await assert.rejects(service.acceptResult({
    deviceId: secondDevice.deviceId,
    commandId: queued.id,
    statusCode: 200,
    body: { account: {} },
  }), (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
  const reconnectedService = fixedTimeService(store, () => initialTime);
  await reconnectedService.acceptResult({
    deviceId: device.deviceId,
    commandId: queued.id,
    statusCode: 200,
    body: { account: { balance: 1 } },
  });
  await assert.rejects(service.acceptResult({
    deviceId: device.deviceId,
    commandId: queued.id,
    statusCode: 200,
    body: { account: { balance: 1 } },
  }), (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
});

test("expired jobs cannot be claimed or accepted after the deadline", async () => {
  const store = new MemoryOutboundStore();
  let now = initialTime;
  const service = fixedTimeService(store, () => now);
  const pairing = await service.createPairing("owner-a");
  const device = await service.enroll(pairing.pairingCode);
  const command = await store.enqueue(
    device.deviceId,
    "health",
    new Date(initialTime.getTime() + 100),
    initialTime,
  );
  now = new Date(initialTime.getTime() + 101);
  assert.deepEqual(await service.poll(device.deviceId), { commands: [] });
  await assert.rejects(service.acceptResult({
    deviceId: device.deviceId,
    commandId: command.id,
    statusCode: 200,
    body: {},
  }), (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 410);
});

test("claimed results support native M1 batches below 2 MiB and reject oversized payloads", async () => {
  const store = new MemoryOutboundStore();
  const service = fixedTimeService(store, () => initialTime);
  const pairing = await service.createPairing("owner-a");
  const device = await service.enroll(pairing.pairingCode);
  const candles = Array.from({ length: 500 }, (_, index) => ({
    timestamp: new Date(initialTime.getTime() + index * 60_000).toISOString(),
    open: 6500.1 + index / 100,
    high: 6501.4 + index / 100,
    low: 6499.8 + index / 100,
    close: 6500.9 + index / 100,
    tickVolume: 217,
  }));
  assert.ok(Buffer.byteLength(JSON.stringify(candles), "utf8") > 64 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(candles), "utf8") < 2 * 1024 * 1024);
  const nativeRates = await store.enqueue(
    device.deviceId,
    "rates?count=500",
    new Date(initialTime.getTime() + 15_000),
    initialTime,
  );
  await service.poll(device.deviceId);
  await service.acceptResult({
    deviceId: device.deviceId,
    commandId: nativeRates.id,
    statusCode: 200,
    body: { accountId: "12345678", candles },
  });

  const oversized = await store.enqueue(
    device.deviceId,
    "rates?count=500",
    new Date(initialTime.getTime() + 15_000),
    initialTime,
  );
  await service.poll(device.deviceId);
  await assert.rejects(service.acceptResult({
    deviceId: device.deviceId,
    commandId: oversized.id,
    statusCode: 200,
    body: { payload: "x".repeat(2 * 1024 * 1024) },
  }), (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 400);
});

test("the first verified account identity is immutable for the enrolled device", async () => {
  const store = new MemoryOutboundStore();
  const service = fixedTimeService(store, () => initialTime);
  const pairing = await service.createPairing("owner-a");
  const device = await service.enroll(pairing.pairingCode);
  const first = await store.enqueue(
    device.deviceId,
    "account",
    new Date(initialTime.getTime() + 15_000),
    initialTime,
  );
  await service.poll(device.deviceId);
  await service.acceptResult({
    deviceId: device.deviceId,
    commandId: first.id,
    statusCode: 200,
    body: { account: { externalAccountId: "12345678" } },
  });
  assert.equal(store.devices.get(device.deviceId)?.lastAccountId, "12345678");

  const changed = await store.enqueue(
    device.deviceId,
    "account",
    new Date(initialTime.getTime() + 15_000),
    initialTime,
  );
  await service.poll(device.deviceId);
  await assert.rejects(service.acceptResult({
    deviceId: device.deviceId,
    commandId: changed.id,
    statusCode: 200,
    body: { account: { externalAccountId: "87654321" } },
  }), (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
  assert.equal(store.commands.get(changed.id)?.status, "claimed");
});

class MemoryAuditRepository implements BridgeAuditRepository {
  async list(): Promise<BrokerAuditEvent[]> { return []; }
  async append(_event: BrokerAuditEvent): Promise<void> {}
  async loadDataStatus(): Promise<BrokerDataStatusSnapshot | undefined> { return undefined; }
  async saveDataStatus(
    _endpoint: keyof BrokerDataStatusSnapshot,
    _status: BrokerDataStatusSnapshot[keyof BrokerDataStatusSnapshot],
  ): Promise<void> {}
}

test("adapter uses the explicit outbound device transport and never enables LIVE orders", async () => {
  const requests: Array<{ deviceId: string; path: string; timeoutMs: number }> = [];
  const adapter = new Mt5BridgeAdapter({
    env: {
      MT5_BRIDGE_TRANSPORT: "outbound",
      MT5_OUTBOUND_DEVICE_ID: "device-fixed-by-operator",
      MT5_BRIDGE_TIMEOUT_MS: "20000",
    },
    auditStore: new BridgeAuditStore(new MemoryAuditRepository()),
    now: () => initialTime,
    fetchImpl: async () => {
      throw new Error("HTTP bridge must not be called.");
    },
    outboundTransport: {
      async request(deviceId, path, timeoutMs) {
        requests.push({ deviceId, path, timeoutMs });
        return { quotes: [{ symbol: "EUR/USD", bid: 1.08, ask: 1.0801, timestamp: initialTime.toISOString() }] };
      },
    },
  });
  const quotes = await adapter.getQuotes(["EUR/USD"]);
  assert.equal(quotes.length, 1);
  assert.equal(requests[0]?.deviceId, "device-fixed-by-operator");
  assert.equal(requests[0]?.path, "quotes?symbols=EUR%2FUSD");
  assert.equal(requests[0]?.timeoutMs, 10_000);
  await assert.rejects(adapter.submitOrder({} as never), BrokerUnavailableError);
  await assert.rejects(adapter.submitDemoOrder({} as never), /read-only/);

  const missingDevice = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound" },
    auditStore: new BridgeAuditStore(new MemoryAuditRepository()),
    now: () => initialTime,
  });
  const status = await missingDevice.getStatus();
  assert.equal(status.status, "blocked");
  assert.match(status.message, /MT5_OUTBOUND_DEVICE_ID/);
});

test("outbound polling gets a ten-second default transport budget without enabling orders", async () => {
  let timeout: number | undefined;
  const adapter = new Mt5BridgeAdapter({
    env: { MT5_BRIDGE_TRANSPORT: "outbound", MT5_OUTBOUND_DEVICE_ID: "fixture-pc" },
    auditStore: new BridgeAuditStore(new MemoryAuditRepository()),
    now: () => initialTime,
    outboundTransport: { async request(_device, _path, budget) {
      timeout = budget;
      return { quotes: [{ symbol: "EUR/USD", bid: 1.08, ask: 1.0801,
        timestamp: initialTime.toISOString() }] };
    } },
  });
  await adapter.getQuotes(["EUR/USD"]);
  assert.equal(timeout, 10000);
  await assert.rejects(adapter.submitDemoOrder({} as never), /read-only/);
});