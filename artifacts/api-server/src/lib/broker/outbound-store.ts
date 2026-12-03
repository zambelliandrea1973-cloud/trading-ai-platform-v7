import { nativeMarketCopies } from "./native-market-copies";
import {
  COMMAND_TTL_MS,
  hashSecret,
  isWhitelistedReadPath,
  isWhitelistedMt4ReadPath,
  MAX_COMMAND_WAIT_MS,
  newDeviceId,
  newSecret,
  PAIRING_TTL_MS,
  resultPayloadIsBounded,
  secretMatches,
  type OutboundCommand,
  type OutboundClientIdentity,
  type OutboundCommandResult,
  type OutboundDeviceStatus,
} from "./outbound-contract";
import { isBertoCommandPath } from "./berto-command";
import { isAndrea10CommandPath } from "../andrea10/native-command";
import { coalesceQueuedRead, type PendingOutboundRead } from "./queued-read-coalescer";

export interface OutboundPairingRecord {
  clerkUserId: string;
  pairingCodeHash: string;
  expiresAt: Date;
  consumedAt: Date | null;
  displayName?: string | null;
}

export interface OutboundDeviceRecord extends OutboundDeviceStatus {
  terminalType?: "MT4" | "MT5";
  clerkUserId: string;
  tokenHash: string;
}

export interface OutboundCommandRecord extends OutboundCommandResult {
  id: string;
  deviceId: string;
  path: string;
  expiresAt: Date;
  callerDeadlineAt: Date;
  resultCollectionUntil: Date | null;
  claimTokenHash: string | null;
  resultHash: string | null;
  resultLate: boolean;
  createdAt: Date;
  claimedAt: Date | null;
}

export type OutboundCompleteResult =
  | { state: "completed" | "duplicate"; late: boolean }
  | "expired"
  | "not-claimed"
  | "account-changed"
  | "result-conflict";

export interface Mt5OutboundStore {
  createPairing(
    clerkUserId: string,
    pairingCodeHash: string,
    expiresAt: Date,
    now: Date,
    displayName?: string | null,
    terminalType?: "MT4" | "MT5",
  ): Promise<boolean>;
  listDevices(clerkUserId: string, terminalType?: "MT4" | "MT5"): Promise<OutboundDeviceStatus[]>;
  enrollDevice(
    pairingCodeHash: string,
    device: { id: string; tokenHash: string; pairedAt: Date; terminalType?: "MT4" | "MT5" },
    now: Date,
  ): Promise<OutboundDeviceRecord | undefined>;
  getDevice(deviceId: string): Promise<OutboundDeviceRecord | undefined>;
  enqueue(
    deviceId: string,
    path: string,
    expiresAt: Date,
    now: Date,
    callerDeadlineAt?: Date,
    readBudgetMs?: number,
    terminalType?: "MT4" | "MT5",
  ): Promise<OutboundCommand>;
  claimNext(
    deviceId: string,
    now: Date,
    identity?: OutboundClientIdentity,
    claimToken?: string,
  ): Promise<OutboundCommand | undefined>;
  complete(
    deviceId: string,
    commandId: string,
    claimToken: string,
    statusCode: number,
    body: unknown,
    now: Date,
  ): Promise<OutboundCompleteResult>;
  getCommand(commandId: string): Promise<OutboundCommandRecord | undefined>;
  expireCommand(commandId: string, now: Date): Promise<void>;
}

export interface OutboundPairing {
  pairingCode: string;
  expiresAt: Date;
}

export interface OutboundEnrolledDevice {
  deviceId: string;
  token: string;
}

export class OutboundRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "OutboundRequestError";
  }
}

/** Only read failures qualify for quicker recovery; an uncertain order never does. */
export class OutboundReadHttpError extends OutboundRequestError {
  readonly endpoint: string;
  constructor(path: string, public readonly bridgeStatusCode: number) {
    super(`Bridge read endpoint returned HTTP ${bridgeStatusCode}.`, 503);
    this.endpoint = path.split("?")[0]!;
  }
}

export class OutboundReadTimeoutError extends OutboundRequestError {
  readonly endpoint: string;
  constructor(path: string, readonly expired = false) {
    super(expired ? "Outbound bridge command expired." : "Outbound bridge response timed out.", 503);
    this.name = "OutboundReadTimeoutError";
    this.endpoint = path.split("?")[0]!;
  }
}

export class Mt5OutboundService {
  constructor(
    private readonly store: Mt5OutboundStore,
    private readonly now: () => Date = () => new Date(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly terminalType: "MT4" | "MT5" = "MT5",
  ) {}

  async createPairing(clerkUserId: string, displayName?: string): Promise<OutboundPairing> {
    if (displayName !== undefined && (
      typeof displayName !== "string" || !displayName.trim() ||
      displayName.length > 60 || /[\u0000-\u001f\u007f]/.test(displayName)
    )) {
      throw new OutboundRequestError("PC name must contain 1–60 characters without control characters.", 400);
    }
    const pairingCode = newSecret();
    const expiresAt = new Date(this.now().getTime() + PAIRING_TTL_MS);
    const created = await this.store.createPairing(
      clerkUserId,
      hashSecret(pairingCode),
      expiresAt,
      this.now(),
      displayName?.trim() ?? null,
      this.terminalType,
    );
    if (!created) {
      throw new OutboundRequestError("A live pairing code already exists.", 429);
    }
    return { pairingCode, expiresAt };
  }

  listDevices(clerkUserId: string): Promise<OutboundDeviceStatus[]> {
    return this.store.listDevices(clerkUserId, this.terminalType);
  }

  async enroll(pairingCode: string): Promise<OutboundEnrolledDevice> {
    const token = newSecret();
    const device = {
      id: newDeviceId(),
      tokenHash: hashSecret(token),
      pairedAt: this.now(),
      terminalType: this.terminalType,
    };
    // Enrollment storage compares the submitted code hash; the supplied code
    // itself never crosses the persistence boundary.
    const enrolled = await this.store.enrollDevice(
      hashSecret(pairingCode),
      device,
      this.now(),
    );
    if (!enrolled) {
      throw new OutboundRequestError("Pairing code is invalid, expired, or already used.", 401);
    }
    return { deviceId: enrolled.deviceId, token };
  }

  async authenticateDevice(
    deviceId: string,
    presentedToken: string | undefined,
  ): Promise<OutboundDeviceRecord> {
    if (
      !presentedToken ||
      presentedToken.length !== 43 ||
      !/^[A-Za-z0-9_-]+$/.test(presentedToken)
    ) {
      throw new OutboundRequestError("Device authentication required.", 401);
    }
    const device = await this.store.getDevice(deviceId);
    if (
      !device ||
      device.status !== "paired" ||
      (device.terminalType ?? "MT5") !== this.terminalType ||
      !secretMatches(presentedToken, device.tokenHash)
    ) {
      throw new OutboundRequestError("Device authentication rejected.", 401);
    }
    return device;
  }

  async poll(
    deviceId: string,
    identity?: OutboundClientIdentity,
    dispatchAllowed = true,
  ): Promise<{ commands: OutboundCommand[] }> {
    const started = performance.now();
    const pollAt = this.now();
    const command = await this.store.claimNext(
      deviceId, pollAt, identity, dispatchAllowed ? newSecret() : "",
    );
    if (!command) return { commands: [] };
    const receivedAt = pollAt.getTime() + Math.ceil(performance.now() - started);
    const resultCollectionUntil = command.resultCollectionUntil;
    const claimToken = command.claimToken;
    if (!resultCollectionUntil || !claimToken) {
      throw new OutboundRequestError("Outbound claim is missing its lease.", 503);
    }
    return {
      commands: [{
        ...command,
        executionRemainingMs: Math.max(0, command.expiresAt.getTime() - receivedAt),
        resultCollectionRemainingMs: Math.max(0, resultCollectionUntil.getTime() - receivedAt),
      }],
    };
  }

  async acceptResult(input: {
    deviceId: string;
    commandId: string;
    claimToken: string;
    statusCode: number;
    body: unknown;
  }): Promise<{ duplicate: boolean; late: boolean }> {
    if (
      typeof input.claimToken !== "string" ||
      input.claimToken.length !== 43 ||
      !/^[A-Za-z0-9_-]+$/.test(input.claimToken) ||
      !Number.isInteger(input.statusCode) ||
      input.statusCode < 100 ||
      input.statusCode > 599 ||
      !resultPayloadIsBounded(input.body)
    ) {
      throw new OutboundRequestError("Result payload is invalid or too large.", 400);
    }
    const result = await this.store.complete(
      input.deviceId,
      input.commandId,
      input.claimToken,
      input.statusCode,
      input.body,
      this.now(),
    );
    if (result === "expired") {
      throw new OutboundRequestError("Command has expired.", 410);
    }
    if (typeof result === "string") {
      if (result === "account-changed") {
        throw new OutboundRequestError(
          "Device account identity changed; command result rejected.",
          409,
        );
      }
      if (result === "result-conflict") {
        throw new OutboundRequestError("A different result was already recorded for this claim.", 409);
      }
      throw new OutboundRequestError("Command is not claimed by this device.", 409);
    }
    return { duplicate: result.state === "duplicate", late: result.late };
  }

  async request(
    deviceId: string,
    path: string,
    timeoutMs: number,
    executionFamily: boolean | "ANDREA10" = false,
  ): Promise<unknown> {
    const bertoExecution = executionFamily !== false;
    if (this.terminalType === "MT4" && executionFamily !== false) {
      throw new OutboundRequestError("MT4 outbound bridge is read-only.", 403);
    }
    if (!(executionFamily === "ANDREA10" ? isAndrea10CommandPath(path) :
      bertoExecution ? isBertoCommandPath(path) :
        this.terminalType === "MT4" ? isWhitelistedMt4ReadPath(path) : isWhitelistedReadPath(path))) {
      throw new OutboundRequestError("Outbound bridge path is not an allowed read endpoint.", 400);
    }
    const boundedTimeout = Math.min(
      Math.max(1, Math.floor(timeoutMs)),
      MAX_COMMAND_WAIT_MS,
    );
    if (!bertoExecution) {
      const started = performance.now();
      const deadline = this.now().getTime() + boundedTimeout;
      const remaining = () => Math.floor(Math.min(deadline - this.now().getTime(),
        boundedTimeout - (performance.now() - started)));
      const read = async () => {
        // A joined queued read keeps its original expiry. If it expires before
        // this caller's deadline, abandon it and obtain one new sample, using
        // only the caller's REMAINING budget. Never replay an execution command.
        for (let attempt = 0; attempt < 2; attempt++) {
          const budget = attempt === 0 ? boundedTimeout : remaining();
          if (budget <= 0) throw new OutboundReadTimeoutError(path);
          const attemptStarted = { wall: this.now(), monotonic: performance.now() };
          try {
            return await coalesceQueuedRead(
              this.store,
              JSON.stringify([deviceId, path, budget]),
              this.now,
        () => this.startRequest(deviceId, path, budget, false, attemptStarted),
            );
          } catch (error) {
            const expired = error instanceof OutboundReadTimeoutError ||
              error instanceof OutboundReadHttpError && error.bridgeStatusCode === 410;
            if (attempt !== 0 || !expired || remaining() <= 0) throw error;
          }
        }
        throw new OutboundReadTimeoutError(path);
      };
      // The deadline also covers waiting for coalescing/DB lookups, not just
      // the final dispatched request. A stalled old lookup must not hold us open.
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new OutboundReadTimeoutError(path)), boundedTimeout);
        read().then(value => { clearTimeout(timer); resolve(value); },
          error => { clearTimeout(timer); reject(error); });
      });
    }
    // Orders/protection/close/cancel remain independent and are never retried
    // or coalesced by this transport optimization.
    return this.startRequest(deviceId, path, boundedTimeout, true).result;
  }

  private startRequest(
    deviceId: string,
    path: string,
    boundedTimeout: number,
    bertoExecution: boolean,
    readStarted?: { wall: Date; monotonic: number },
  ): PendingOutboundRead {
    const monotonicStarted = readStarted?.monotonic ?? performance.now();
    const createdAt = readStarted?.wall ?? this.now();
    const deadline = createdAt.getTime() + boundedTimeout;
    if (readStarted && (this.now().getTime() >= deadline ||
      performance.now() - monotonicStarted >= boundedTimeout)) {
      throw new OutboundReadTimeoutError(path);
    }
    const executionExpiresAt = new Date(
      createdAt.getTime() + (bertoExecution ? COMMAND_TTL_MS : boundedTimeout),
    );
    const command = this.store.enqueue(
      deviceId,
      path,
      executionExpiresAt,
      createdAt,
      new Date(deadline),
      bertoExecution ? undefined : boundedTimeout,
      this.terminalType,
    );
    const waiting = this.waitForResult(
      command, deviceId, path, deadline, bertoExecution, monotonicStarted, boundedTimeout,
    );
    // A database operation may outlive this caller. Stop waiting without
    // cancelling/requeuing a claim, and let the existing reconciliation finish.
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(bertoExecution
        ? new OutboundRequestError("Outbound bridge response timed out.", 503)
        : new OutboundReadTimeoutError(path)),
      Math.max(0, boundedTimeout - (performance.now() - monotonicStarted)));
      waiting.then(value => {
        clearTimeout(timer);
        resolve(value);
      }, error => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return {
      command,
      deadline,
      result,
    };
  }

  private async waitForResult(
    queued: Promise<OutboundCommand>,
    deviceId: string,
    path: string,
    deadline: number,
    bertoExecution: boolean,
    monotonicStarted: number,
    boundedTimeout: number,
  ): Promise<unknown> {
    const command = await queued;
    // A queued read shared by another API process retains its FIRST deadline.
    const effectiveDeadline = Math.min(deadline, command.expiresAt.getTime());
    const callerStillWaiting = () => this.now().getTime() < effectiveDeadline &&
      performance.now() - monotonicStarted < boundedTimeout;
    while (callerStillWaiting()) {
      const result = await this.store.getCommand(command.id);
      // Database latency cannot extend the original caller wait.
      if (!callerStillWaiting()) break;
      if (result?.status === "completed") {
        if (result.resultLate) {
          if (!bertoExecution) throw new OutboundReadTimeoutError(path, true);
          throw new OutboundRequestError("Outbound bridge result arrived after the caller deadline.", 503);
        }
        if (result.statusCode === undefined || result.body === undefined) {
          throw new OutboundRequestError("Device returned an incomplete command result.", 502);
        }
        if (result.statusCode < 200 || result.statusCode >= 300) {
          if (!bertoExecution) throw new OutboundReadHttpError(path, result.statusCode);
          throw new OutboundRequestError(
            `Bridge execution endpoint returned HTTP ${result.statusCode}; outcome requires reconciliation.`,
            503,
          );
        }
        if (!bertoExecution && path === "berto/state") nativeMarketCopies.capture(deviceId, result.body);
        return result.body;
      }
      if (result?.status === "expired") {
        if (!bertoExecution) throw new OutboundReadTimeoutError(path, true);
        throw new OutboundRequestError("Outbound bridge command expired.", 503);
      }
      await this.sleep(100);
    }
    // A caller timeout is not permission to revoke a claimed command or its
    // result lease. The store only expires it if it is still queued and stale.
    await this.store.expireCommand(command.id, this.now());
    if (!bertoExecution) throw new OutboundReadTimeoutError(path);
    throw new OutboundRequestError("Outbound bridge response timed out.", 503);
  }
}