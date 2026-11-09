import assert from "node:assert/strict";
import test from "node:test";
import {
  Mt5OutboundService,
  OutboundRequestError,
  type Mt5OutboundStore,
  type OutboundCompleteResult,
} from "../src/lib/broker/outbound-store";
import {
  hashSecret,
  hashOutboundResult,
  newSecret,
  OUTBOUND_RESULT_COLLECTION_TTL_MS,
  type OutboundCommand,
  type OutboundDeviceStatus,
} from "../src/lib/broker/outbound-contract";
import type {
  OutboundCommandRecord,
  OutboundDeviceRecord,
} from "../src/lib/broker/outbound-store";
import { Mt5BridgeAdapter } from "../src/lib/broker/mt5-bridge-adapter";
import { encodeBertoCommand } from "../src/lib/broker/berto-command";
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
  readonly tokens = new Map<string, string>();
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
    callerDeadlineAt: Date = expiresAt,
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
      callerDeadlineAt,
      createdAt: now,
      claimedAt: null,
      resultCollectionUntil: null,
      claimTokenHash: null,
      resultHash: null,
      resultLate: false,
    };
    this.commands.set(command.id, command);
    return { id: command.id, path: command.path, expiresAt: command.expiresAt };
  }

  async claimNext(deviceId: string, now: Date, _identity?: unknown, claimToken = newSecret()) {
    const command = [...this.commands.values()].find(
      (candidate) => candidate.deviceId === deviceId && candidate.status === "queued",
    );
    if (!command) return undefined;
    if (command.expiresAt <= now) {
      command.status = "expired";
      return undefined;
    }
    command.status = "claimed";
    command.claimedAt = now;
    command.claimTokenHash = hashSecret(claimToken);
    command.resultCollectionUntil = new Date(now.getTime() + OUTBOUND_RESULT_COLLECTION_TTL_MS);
    this.tokens.set(command.id, claimToken);
    return {
      id: command.id, path: command.path, expiresAt: command.expiresAt,
      claimToken, resultCollectionUntil: command.resultCollectionUntil,
      queueMs: now.getTime() - command.createdAt.getTime(), claimDatabaseMs: 0,
    };
  }

  async complete(
    deviceId: string,
    commandId: string,
    claimToken: string,
    statusCode: number,
    body: unknown,
    now: Date,
  ): Promise<OutboundCompleteResult> {
    const command = this.commands.get(commandId);
    if (!command || command.deviceId !== deviceId) {
      return "not-claimed";
    }
    if (command.claimTokenHash !== hashSecret(claimToken)) return "not-claimed";
    const resultHash = hashOutboundResult(statusCode, body);
    if (command.status === "completed") {
      return command.resultHash === resultHash
        ? { state: "duplicate", late: command.resultLate } : "result-conflict";
    }
    if (command.status !== "claimed") return "not-claimed";
    if (!command.resultCollectionUntil || command.resultCollectionUntil <= now) return "expired";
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
    command.resultHash = resultHash;
    command.resultLate = now >= command.callerDeadlineAt || now >= command.expiresAt;
    return { state: "completed", late: command.resultLate };
  }

  async getCommand(id: string) {
    return this.commands.get(id);
  }

  async expireCommand(id: string, now: Date) {
    const command = this.commands.get(id);
    if (command && command.status === "queued" && command.expiresAt <= now) {
      command.status = "expired";
    }
  }
}

function fixedTimeService(store: MemoryOutboundStore, now: () => Date) {
  return new Mt5OutboundService(store, now, async () => {});
}

const flushReads = () => new Promise<void>(resolve => setImmediate(resolve));

async function queuedReadFixture() {
  const store = new MemoryOutboundStore();
  const service = new Mt5OutboundService(store, () => new Date(), flushReads);
  const secondService = new Mt5OutboundService(store, () => new Date(), flushReads);
  const pairing = await service.createPairing("queue-owner");
  const device = await service.enroll(pairing.pairingCode);
  const reply = async (body: unknown = { heartbeatAt: initialTime.toISOString() }, statusCode = 200) => {
    const command = (await service.poll(device.deviceId)).commands[0];
    assert.ok(command);
    await service.acceptResult({ deviceId: device.deviceId, commandId: command.id,
      claimToken: command.claimToken!, statusCode, body });
    return command;
  };
  return { store, service, secondService, device, reply };
}

test("twenty concurrent identical queued reads across adapters dispatch once, without refreshing timestamps", async () => {
  const { store, service, secondService, device, reply } = await queuedReadFixture();
  const results = Array.from({ length: 20 }, (_, i) =>
    (i % 2 ? service : secondService).request(device.deviceId, "health", 2000));
  await flushReads();
  assert.equal(store.commands.size, 1);
  await reply({ heartbeatAt: initialTime.toISOString(), nested: { value: 1 } });
  const bodies = await Promise.all(results) as Array<{ heartbeatAt: string; nested: { value: number } }>;
  assert.ok(bodies.every(body => body.heartbeatAt === initialTime.toISOString()));
  bodies[0]!.nested.value = 99;
  assert.equal(bodies[1]!.nested.value, 1);
  // A completed response is never a cache hit, even on the next immediate read.
  const next = service.request(device.deviceId, "health", 2000);
  await flushReads();
  assert.equal(store.commands.size, 2);
  await reply({ heartbeatAt: "new-sample" });
  assert.deepEqual(await next, { heartbeatAt: "new-sample" });
});

for (const fixture of [
  { endpoint: "account", queueMs: 8950 },
  { endpoint: "health", queueMs: 9713 },
  { endpoint: "health", queueMs: 9854 },
  { endpoint: "account", queueMs: 8595 },
]) {
  test(`documented 410 queue timing ${fixture.endpoint}/${fixture.queueMs}ms: late receipt survives caller timeout`, async () => {
    const store = new MemoryOutboundStore();
    let now = initialTime;
    const service = new Mt5OutboundService(store, () => now, flushReads);
    const pair = await service.createPairing("timing-fixture");
    const device = await service.enroll(pair.pairingCode);
    const pending = service.request(device.deviceId, fixture.endpoint, 10000);
    const timedOut = assert.rejects(pending, /timed out/);
    await flushReads();
    now = new Date(initialTime.getTime() + fixture.queueMs);
    const command = (await service.poll(device.deviceId)).commands[0]!;
    assert.equal(command.queueMs, fixture.queueMs);
    const originalExpiry = command.expiresAt.getTime();
    now = new Date(initialTime.getTime() + 10001);
    await timedOut;
    assert.equal(store.commands.get(command.id)?.status, "claimed");
    assert.equal(store.commands.get(command.id)?.expiresAt.getTime(), originalExpiry);
    const acknowledgment = await service.acceptResult({
      deviceId: device.deviceId, commandId: command.id, claimToken: command.claimToken!,
      statusCode: 200, body: { sample: "legitimately-started-before-expiry" },
    });
    assert.deepEqual(acknowledgment, { duplicate: false, late: true });
    assert.equal(store.commands.get(command.id)?.resultLate, true);
    assert.deepEqual(await service.poll(device.deviceId), { commands: [] });
  });
}

test("ACK replay is canonical, atomic in the store, and valid after the receipt lease ends", async () => {
  const { store, service, device } = await queuedReadFixture();
  const queued = await store.enqueue(device.deviceId, "health",
    new Date(Date.now() + 10000), new Date());
  const claims = await Promise.all([service.poll(device.deviceId), service.poll(device.deviceId)]);
  const commands = claims.flatMap(result => result.commands);
  assert.equal(commands.length, 1, "two clients never receive the same command");
  const command = commands[0]!;
  const input = { deviceId: device.deviceId, commandId: queued.id,
    claimToken: command.claimToken!, statusCode: 200, body: { a: 1, b: { c: 2 } } };
  const receipts = await Promise.all([service.acceptResult(input), service.acceptResult(input)]);
  assert.deepEqual(receipts.map(value => value.duplicate).sort(), [false, true]);
  const expiredLeaseService = fixedTimeService(store, () => new Date(Date.now() + 120000));
  assert.deepEqual(await expiredLeaseService.acceptResult({
    ...input, body: { b: { c: 2 }, a: 1 },
  }), { duplicate: true, late: false });
  await assert.rejects(service.acceptResult({ ...input, body: { a: 2 } }),
    (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
  await assert.rejects(service.acceptResult({ ...input, statusCode: 503 }),
    (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
  await assert.rejects(service.acceptResult({ ...input, claimToken: "x".repeat(43) }),
    (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
  assert.deepEqual(store.commands.get(queued.id)?.body, input.body);
});

test("a database read finishing beyond the caller deadline cannot return a fresh success", async () => {
  const store = new MemoryOutboundStore();
  let now = initialTime;
  const service = new Mt5OutboundService(store, () => now, flushReads);
  const pairing = await service.createPairing("database-delay-fixture");
  const device = await service.enroll(pairing.pairingCode);
  const originalGet = store.getCommand.bind(store);
  store.getCommand = async id => {
    const record = await originalGet(id);
    if (record?.status === "completed") now = new Date(initialTime.getTime() + 10001);
    return record;
  };
  const pending = service.request(device.deviceId, "health", 10000);
  const rejected = assert.rejects(pending, /timed out/);
  await flushReads();
  const command = (await service.poll(device.deviceId)).commands[0]!;
  await service.acceptResult({
    deviceId: device.deviceId, commandId: command.id, claimToken: command.claimToken!,
    statusCode: 200, body: { sample: "on-time-but-database-return-delayed" },
  });
  await rejected;
  assert.equal(store.commands.get(command.id)?.status, "completed");
});

test("the caller deadline still fires while enqueue or a result query is blocked", { timeout: 1000 }, async () => {
  for (const phase of ["enqueue", "read"] as const) {
    const store = new MemoryOutboundStore();
    const service = new Mt5OutboundService(store);
    const pairing = await service.createPairing(`blocked-${phase}`);
    const device = await service.enroll(pairing.pairingCode);
    if (phase === "enqueue") store.enqueue = () => new Promise<OutboundCommand>(() => {});
    else store.getCommand = () => new Promise<OutboundCommandRecord | undefined>(() => {});
    await assert.rejects(service.request(device.deviceId, "health", 20), /timed out/);
  }
});

test("a read after dispatch gets a fresh sample and older completion cannot remove its successor", async () => {
  const { store, service, secondService, device, reply } = await queuedReadFixture();
  const first = service.request(device.deviceId, "berto/state", 2000);
  await flushReads();
  const claimed = (await service.poll(device.deviceId)).commands[0]!;
  const second = secondService.request(device.deviceId, "berto/state", 2000);
  await flushReads();
  assert.equal(store.commands.size, 2);
  await service.acceptResult({
    claimToken: claimed.claimToken!,
    deviceId: device.deviceId, commandId: claimed.id, statusCode: 200, body: { positions: ["old"] },
  });
  assert.deepEqual(await first, { positions: ["old"] });
  const third = service.request(device.deviceId, "berto/state", 2000);
  await flushReads();
  assert.equal(store.commands.size, 2);
  await reply({ positions: ["fresh"] });
  assert.deepEqual(await Promise.all([second, third]), [
    { positions: ["fresh"] }, { positions: ["fresh"] },
  ]);
});

test("queued reads isolate devices, query parameters and timeout budgets", async () => {
  const { store, service, device, reply } = await queuedReadFixture();
  const pairing = await service.createPairing("other-owner");
  const other = await service.enroll(pairing.pairingCode);
  const requests = [
    service.request(device.deviceId, "rates?symbol=US500", 2000),
    service.request(device.deviceId, "rates?symbol=US100", 2000),
    service.request(device.deviceId, "rates?symbol=US500", 1500),
    service.request(other.deviceId, "rates?symbol=US500", 2000),
  ];
  await flushReads();
  assert.equal(store.commands.size, 4);
  for (let i = 0; i < 3; i++) await reply({ sample: i });
  const foreign = (await service.poll(other.deviceId)).commands[0]!;
  await service.acceptResult({
    claimToken: foreign.claimToken!,
    deviceId: other.deviceId, commandId: foreign.id, statusCode: 200, body: { sample: "foreign" },
  });
  assert.deepEqual(await Promise.all(requests), [
    { sample: 0 }, { sample: 1 }, { sample: 2 }, { sample: "foreign" },
  ]);
});

test("failed shared reads are not cached and a later retry enqueues a new command", async () => {
  const { store, service, secondService, device, reply } = await queuedReadFixture();
  const failed = Promise.allSettled([
    service.request(device.deviceId, "account", 2000),
    secondService.request(device.deviceId, "account", 2000),
  ]);
  await flushReads();
  assert.equal(store.commands.size, 1);
  await reply({ error: "unavailable" }, 503);
  assert.ok((await failed).every(result => result.status === "rejected"));
  const retry = service.request(device.deviceId, "account", 2000);
  await flushReads();
  assert.equal(store.commands.size, 2);
  await reply({ account: { balance: 10 } });
  assert.deepEqual(await retry, { account: { balance: 10 } });
});

test("an expired joined read is skipped for one new sample within the newer caller's original budget", async () => {
  const { store, device } = await queuedReadFixture();
  let now = initialTime;
  const service = new Mt5OutboundService(store, () => now, flushReads);
  const first = service.request(device.deviceId, "health", 1000);
  const settled = Promise.allSettled([first]);
  await flushReads();
  now = new Date(initialTime.getTime() + 900);
  const second = service.request(device.deviceId, "health", 1000);
  await flushReads();
  assert.equal(store.commands.size, 1);
  now = new Date(initialTime.getTime() + 1001);
  const results = await settled;
  assert.equal(results[0]!.status, "rejected");
  const error = (results[0] as PromiseRejectedResult).reason;
  assert.equal(error.name, "OutboundReadTimeoutError");
  assert.equal(error.endpoint, "health");
  await flushReads();
  assert.equal(store.commands.size, 2);
  const [old, fresh] = [...store.commands.values()];
  assert.equal(old!.status, "expired");
  assert.equal(old!.expiresAt.getTime(), initialTime.getTime() + 1000);
  assert.ok(fresh!.expiresAt.getTime() <= initialTime.getTime() + 1900,
    "the fresh sample must not extend the newer caller's original deadline");
  const command = (await service.poll(device.deviceId)).commands[0]!;
  assert.equal(command.id, fresh!.id);
  await service.acceptResult({ deviceId: device.deviceId, commandId: command.id,
    claimToken: command.claimToken!, statusCode: 200, body: { sample: "new-usable-quote" } });
  assert.deepEqual(await second, { sample: "new-usable-quote" });
});

test("a coalescing lookup that outlives the caller cannot enqueue an abandoned read", { timeout: 1000 }, async () => {
  const { store, device } = await queuedReadFixture();
  let now = initialTime;
  const service = new Mt5OutboundService(store, () => now, flushReads);
  const first = Promise.allSettled([service.request(device.deviceId, "health", 50)]);
  await flushReads();
  const originalGet = store.getCommand.bind(store);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  store.getCommand = async id => { await gate; return originalGet(id); };
  const second = Promise.allSettled([service.request(device.deviceId, "health", 50)]);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a[0]!.status, "rejected");
  assert.equal(b[0]!.status, "rejected");
  now = new Date(initialTime.getTime() + 51);
  release();
  await flushReads();
  await flushReads();
  assert.equal(store.commands.size, 1, "no new queue entry after this caller's deadline");
});

test("a read joined through persistence cannot extend the stored command deadline", async () => {
  const { store, device } = await queuedReadFixture();
  const original = await store.enqueue(device.deviceId, "health",
    new Date(initialTime.getTime() + 1000), initialTime);
  // Models another API process joining an older command in PostgreSQL.
  store.enqueue = async () => original;
  let now = new Date(initialTime.getTime() + 900);
  const service = new Mt5OutboundService(store, () => now, flushReads);
  const result = Promise.allSettled([service.request(device.deviceId, "health", 1000)]);
  await flushReads();
  now = new Date(initialTime.getTime() + 1001);
  const [settled] = await result;
  assert.equal(settled!.status, "rejected");
  assert.equal((settled as PromiseRejectedResult).reason.name, "OutboundReadTimeoutError");
  assert.equal(store.commands.size, 1);
});

test("execution commands never share a queued read or another execution command", async () => {
  const { store, service, device, reply } = await queuedReadFixture();
  const path = encodeBertoCommand({
    action: "close", requestId: "a".repeat(64), accountId: "12345678",
    brokerSymbol: "US500", settingsHash: "b".repeat(64),
    expiresAt: new Date(Date.now() + 10000).toISOString(), ticket: "1",
  });
  const requests = [
    service.request(device.deviceId, path, 2000, true),
    service.request(device.deviceId, path, 2000, true),
  ];
  await flushReads();
  assert.equal(store.commands.size, 2);
  await reply({ result: "first" });
  await reply({ result: "second" });
  assert.deepEqual(await Promise.all(requests), [{ result: "first" }, { result: "second" }]);
  await assert.rejects(service.request(device.deviceId, path, 2000), /not an allowed read endpoint/);
});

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
    claimToken: store.tokens.get(queued.id)!,
    statusCode: 200,
    body: { account: {} },
  }), (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
  const reconnectedService = fixedTimeService(store, () => initialTime);
  await reconnectedService.acceptResult({
    deviceId: device.deviceId,
    commandId: queued.id,
    claimToken: store.tokens.get(queued.id)!,
    statusCode: 200,
    body: { account: { balance: 1 } },
  });
  assert.deepEqual(await service.acceptResult({
    deviceId: device.deviceId,
    commandId: queued.id,
    claimToken: store.tokens.get(queued.id)!,
    statusCode: 200,
    body: { account: { balance: 1 } },
  }), { duplicate: true, late: false });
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
    claimToken: "x".repeat(43),
    statusCode: 200,
    body: {},
  }), (error: unknown) => error instanceof OutboundRequestError && error.statusCode === 409);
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
    claimToken: store.tokens.get(nativeRates.id)!,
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
    claimToken: store.tokens.get(oversized.id)!,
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
    claimToken: store.tokens.get(first.id)!,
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
    claimToken: store.tokens.get(changed.id)!,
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