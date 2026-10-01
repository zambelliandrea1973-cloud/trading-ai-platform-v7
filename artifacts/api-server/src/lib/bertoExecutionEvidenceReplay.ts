import {
  BERTO_RULES,
  calculateRiskSizedLots,
  closeBertoSession,
  fillBertoPending,
  resolveBertoSettings,
  updateBertoTrailingStop,
  type BertoSettings,
  type BertoLevelState,
} from "./bertoGoldenSetup";
import type { NormalizedNativeCandle } from "./broker/contract";
import type { VerifiedExecutionQuote } from "./demoVirtualExecution";
import {
  MAX_BERTO_EXECUTION_GAP_MS,
  type BertoExecutionHistory,
  type BertoExecutableTick,
  type BertoExitReason,
  type BertoHistoricalExecutionInput,
  type BertoHistoricalExecutionResult,
  type BertoVirtualTradeMeasurement,
} from "./bertoExecutionEvidenceTypes";

const MINUTE_MS = 60_000;
const FORCED_EXIT_TOLERANCE_MS = 5_000;
const NEW_YORK_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const NEW_YORK_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function replayBertoExecutionHistory(
  input: BertoHistoricalExecutionInput,
): BertoHistoricalExecutionResult {
  const validationIssue = validateReplayInput(input);
  if (validationIssue) return { state: "WAIT_DATA", reason: validationIssue };

  const history = input.history;
  const accountContext = input.accountContext!;
  const settings = resolveBertoSettings(input.settings);
  const pointValueAccountCurrency = convertToAccountCurrency(
    history.pointValuePerUnit,
    history.pointValueCurrency,
    accountContext.currency,
    history.pointValueConversion,
  );
  const marginPerLotAccountCurrency = convertToAccountCurrency(
    history.marginRequiredPerLot,
    history.marginCurrency,
    accountContext.currency,
    history.marginConversion,
  );
  if (pointValueAccountCurrency === undefined || marginPerLotAccountCurrency === undefined) {
    return {
      state: "WAIT_DATA",
      reason: "Verified point value and margin must be denominated in the account currency or carry verified FX conversion.",
    };
  }
  const order = input.pending.order!;
  const configuredStopDistance = order.direction === "LONG"
    ? order.entryStop - order.stopLoss
    : order.stopLoss - order.entryStop;
  if (Math.abs(configuredStopDistance - settings.stopPoints) > 1e-8
    || Math.abs(order.trailingDistancePoints - settings.trailingDistancePoints) > 1e-8) {
    return { state: "WAIT_DATA", reason: "Berto stop/trailing metadata does not match the validated settings." };
  }
  const maxRiskAmount = accountContext.balance * settings.riskPercent / 100;
  let quantity = 0;

  const firstTouchedAt = Date.parse(input.pending.firstTouchedAt!);
  const forcedBoundaryAt = nySessionBoundary(input.sessionDate, input.sessionKind);
  let state = input.pending;
  let openTick: BertoExecutableTick | undefined;
  let openAt: string | undefined;
  let nextTrailingCandleStart: number | undefined;
  const postFillMinuteExtrema = new Map<number, { low: number; high: number }>();
  let exitTick: BertoExecutableTick | undefined;
  let exitAt: string | undefined;
  let exitReason: BertoExitReason | undefined;

  for (const tick of history.ticks) {
    const timestamp = Date.parse(tick.timestamp);
    if (timestamp <= firstTouchedAt) continue;
    if (timestamp < Date.parse(input.from) || timestamp > Date.parse(input.to)
      || timestamp > Date.parse(input.cycleAt) || timestamp > Date.parse(input.now)) {
      return { state: "WAIT_DATA", reason: "Execution tick is outside the authorized historical cycle window." };
    }

    if (!openTick) {
      const executableCrossed = order.direction === "LONG"
        ? tick.ask >= order.entryStop
        : tick.bid <= order.entryStop;
      if (!executableCrossed) continue;

      const entryCandleStart = Math.floor(timestamp / MINUTE_MS) * MINUTE_MS;
      const touchedCandleStart = Math.floor(firstTouchedAt / MINUTE_MS) * MINUTE_MS;
      if (entryCandleStart === touchedCandleStart) {
        if (!hasProvenSameMinuteTouch(history.ticks, tick, input.pending, order.direction)) {
          return {
            state: "WAIT_DATA",
            reason: "Same-minute breakout lacks complete chronological executable proof of arrival at the level before crossing the entry stop.",
          };
        }
      }

      const rawSpread = tick.spread;
      state = fillBertoPending(state, {
        at: tick.timestamp,
        low: tick.bid,
        high: tick.ask,
        spreadPoints: rawSpread,
        executionPrice: order.direction === "LONG" ? tick.ask : tick.bid,
      }, input.sessionKind);
      if (state.state === "DISCARDED_SPREAD" || state.state === "DISCARDED_CHASE") {
        return { state: "WAIT_DATA", reason: `Berto entry rejected by its ${state.state.toLowerCase()} rule.` };
      }
      if (state.state === "POSITION_OPEN") {
        const entryFill = order.direction === "LONG"
          ? tick.ask + tick.slippage
          : tick.bid - tick.slippage;
        const actualChase = order.direction === "LONG"
          ? entryFill - order.entryStop
          : order.entryStop - entryFill;
        if (actualChase > BERTO_RULES.maximumChasePoints) {
          return {
            state: "WAIT_DATA",
            reason: "Berto entry rejected because adverse slippage exceeds its maximum chase rule.",
          };
        }
        const actualRiskPerLot = Math.max(
          (settings.stopPoints + rawSpread) * pointValueAccountCurrency,
          Math.abs(entryFill - order.stopLoss) * pointValueAccountCurrency,
        );
        quantity = calculateBertoQuantity({
          settings,
          balance: accountContext.balance,
          riskPerLot: actualRiskPerLot,
          minimumLot: history.minimumLot,
          lotStep: history.lotStep,
          brokerMaximumLot: history.maximumLot,
        });
        const actualRiskAmount = quantity * actualRiskPerLot;
        const minimumLotOverride = Math.abs(quantity - history.minimumLot) <= 1e-8
          && actualRiskAmount <= 2 * maxRiskAmount + Math.max(1e-8, maxRiskAmount * 1e-10);
        if (!positive(quantity) || !Number.isFinite(actualRiskAmount)
          || (settings.riskPercent > 0
            && actualRiskAmount > maxRiskAmount + Math.max(1e-8, maxRiskAmount * 1e-10)
            && !minimumLotOverride)) {
          return {
            state: "WAIT_DATA",
            reason: "Berto's current-balance risk sizing, verified account-currency point value, or 2x minimum-lot cap cannot satisfy the declared limit.",
          };
        }
        if (quantity * marginPerLotAccountCurrency > accountContext.freeMargin
          + Math.max(1e-8, accountContext.freeMargin * 1e-10)) {
          return {
            state: "WAIT_DATA",
            reason: "Verified free margin is insufficient for the Berto quantity and per-lot margin requirement.",
          };
        }
        openTick = tick;
        openAt = tick.timestamp;
        nextTrailingCandleStart = entryCandleStart;
        const executableMark = order.direction === "LONG" ? tick.bid : tick.ask;
        postFillMinuteExtrema.set(entryCandleStart, {
          low: executableMark,
          high: executableMark,
        });
        state = {
          ...state,
          favorableExtreme: executableMark,
        };
      }
      continue;
    }

    if (timestamp > forcedBoundaryAt + FORCED_EXIT_TOLERANCE_MS) {
      return {
        state: "WAIT_DATA",
        reason: "No executable quote verified the forced-session close within its five-second boundary tolerance.",
      };
    }
    const trailingUpdate = updateClosedMinuteTrails(
      state,
      input.nativeM1Candles,
      nextTrailingCandleStart!,
      timestamp,
      postFillMinuteExtrema,
    );
    if (trailingUpdate.state !== "READY") return trailingUpdate;
    state = trailingUpdate.position;
    nextTrailingCandleStart = trailingUpdate.nextCandleStart;

    const stopBeforeTick = state.currentStop!;
    const liquidationPrice = order.direction === "LONG" ? tick.bid : tick.ask;
    const stopped = order.direction === "LONG"
      ? liquidationPrice <= stopBeforeTick
      : liquidationPrice >= stopBeforeTick;
    if (stopped) {
      exitTick = tick;
      exitAt = tick.timestamp;
      exitReason = stopBeforeTick !== order.stopLoss ? "TRAILING_STOP" : "STOP_LOSS";
      break;
    }

    if (order.takeProfit !== null) {
      const targetReached = order.direction === "LONG"
        ? liquidationPrice >= order.takeProfit
        : liquidationPrice <= order.takeProfit;
      if (targetReached) {
        exitTick = tick;
        exitAt = tick.timestamp;
        exitReason = "TAKE_PROFIT";
        break;
      }
    }

    if (timestamp >= forcedBoundaryAt) {
      const forcedClose = closeBertoSession(
        [state],
        tick.timestamp,
        liquidationPrice,
        input.sessionKind,
      )[0]!;
      if (forcedClose.state !== "CLOSED_FORCED") {
        return { state: "WAIT_DATA", reason: "The forced-session boundary quote did not close the Berto position." };
      }
      state = forcedClose;
      exitTick = tick;
      exitAt = tick.timestamp;
      exitReason = "FORCED_SESSION_EXIT";
      break;
    }

    const minuteStart = Math.floor(timestamp / MINUTE_MS) * MINUTE_MS;
    const extrema = postFillMinuteExtrema.get(minuteStart);
    if (extrema) {
      extrema.low = Math.min(extrema.low, liquidationPrice);
      extrema.high = Math.max(extrema.high, liquidationPrice);
    } else {
      postFillMinuteExtrema.set(minuteStart, {
        low: liquidationPrice,
        high: liquidationPrice,
      });
    }
  }

  if (!openTick || !openAt || !exitTick || !exitAt || !exitReason) {
    return {
      state: "WAIT_DATA",
      reason: openTick
        ? "No verified Berto stop or timely forced-session exit is present; open positions are not recorded as closed trades."
        : "Continuous account-bound executable quote history did not verify a Berto stop breakout fill.",
    };
  }

  const openEvidence = quoteEvidence(history, openTick, input.accountId, input.symbol, quantity);
  const closeEvidence = quoteEvidence(history, exitTick, input.accountId, input.symbol, quantity);
  const experimentInitialCapital = input.initialCapital ?? configuredExperimentInitialCapital();
  const measurement: BertoVirtualTradeMeasurement = {
    verified: true,
    closureVerified: true,
    currency: "USD",
    pointValuePerUnit: pointValueAccountCurrency,
    initialCapital: experimentInitialCapital,
    accountBalanceAtSizing: accountContext.balance,
    initialStopPrice: order.stopLoss,
    riskAmount: Number((
      quantity
      * Math.abs(
        (order.direction === "LONG"
          ? openTick.ask + openTick.slippage
          : openTick.bid - openTick.slippage)
        - order.stopLoss,
      )
        * pointValueAccountCurrency
    ).toFixed(8)),
    riskPercent: settings.riskPercent,
    fixedLots: settings.fixedLots,
    maximumLots: settings.maximumLots,
    minimumLot: history.minimumLot,
    stopPoints: settings.stopPoints,
    experimentId: "five-vs-berto-v1",
    exitReason,
    evidence: [
      history.provenance.evidence,
      `Provider coverageComplete=true for ${history.from} through ${history.to}; replay verified a maximum inter-quote gap of ${history.maxGapMs}ms.`,
      `Replayed executable fills and completed post-fill native M1 trailing observations through ${BERTO_RULES.id} v${BERTO_RULES.version} ${exitReason}.`,
    ].join(" "),
  };
  return {
    state: "READY",
    trade: {
      quantity,
      openedAt: openAt,
      closedAt: exitAt,
      openEvidence,
      closeEvidence,
      measurement,
    },
  };
}

function calculateBertoQuantity(input: {
  settings: BertoSettings;
  balance: number;
  riskPerLot: number;
  minimumLot: number;
  lotStep: number;
  brokerMaximumLot: number;
}): number {
  const maximumLots = Math.min(
    input.settings.maximumLots,
    input.brokerMaximumLot,
    BERTO_RULES.maximumLots,
  );
  if (input.settings.riskPercent === 0) {
    const fixed = Math.floor(
      Math.min(input.settings.fixedLots, maximumLots) / input.lotStep + 1e-9,
    ) * input.lotStep;
    return fixed + 1e-9 >= input.minimumLot ? Number(fixed.toFixed(8)) : 0;
  }
  return calculateRiskSizedLots({
    balance: input.balance,
    riskPercent: input.settings.riskPercent,
    riskPerLot: input.riskPerLot,
    minimumLot: input.minimumLot,
    lotStep: input.lotStep,
    brokerMaximumLot: maximumLots,
    maximumLots,
  });
}

function convertToAccountCurrency(
  amount: number,
  sourceCurrency: string,
  accountCurrency: string,
  conversion: BertoExecutionHistory["pointValueConversion"],
): number | undefined {
  if (sourceCurrency === accountCurrency) return amount;
  if (!conversion || !validConversion(conversion, sourceCurrency, accountCurrency))
    return undefined;
  return amount * conversion.rate;
}

function validConversion(
  conversion: BertoExecutionHistory["pointValueConversion"],
  fromCurrency: string,
  toCurrency: string,
  now?: string,
): boolean {
  return !!conversion
    && conversion.verified === true
    && conversion.fromCurrency === fromCurrency
    && conversion.toCurrency === toCurrency
    && positive(conversion.rate)
    && isUtcIso(conversion.observedAt)
    && (!now || Date.parse(conversion.observedAt) <= Date.parse(now))
    && nonEmpty(conversion.evidence);
}

function hasProvenSameMinuteTouch(
  ticks: BertoExecutableTick[],
  breakoutTick: BertoExecutableTick,
  pending: BertoLevelState,
  direction: "LONG" | "SHORT",
): boolean {
  const firstTouchedAt = Date.parse(pending.firstTouchedAt!);
  const breakoutTime = Date.parse(breakoutTick.timestamp);
  const minuteStart = Math.floor(firstTouchedAt / MINUTE_MS) * MINUTE_MS;
  let previouslyOnApproachSide = false;
  let touchIndex = -1;
  const breakoutIndex = ticks.indexOf(breakoutTick);
  if (breakoutIndex < 0) return false;
  for (let index = 0; index <= breakoutIndex; index += 1) {
    const tick = ticks[index]!;
    const timestamp = Date.parse(tick.timestamp);
    if (timestamp < firstTouchedAt || timestamp >= minuteStart + MINUTE_MS
      || timestamp >= breakoutTime) continue;
    const bid = tick.bid;
    if (touchIndex < 0) {
      const arrivedAtLevel = direction === "LONG"
        ? previouslyOnApproachSide && bid >= pending.price
        : previouslyOnApproachSide && bid <= pending.price;
      if (arrivedAtLevel) touchIndex = index;
      previouslyOnApproachSide = direction === "LONG"
        ? bid < pending.price
        : bid > pending.price;
    }
  }
  if (touchIndex < 0) return false;
  const breakoutMinute = Math.floor(breakoutTime / MINUTE_MS) * MINUTE_MS;
  return touchIndex < breakoutIndex && breakoutMinute === minuteStart;
}

function updateClosedMinuteTrails(
  current: BertoLevelState,
  candles: NormalizedNativeCandle[],
  nextCandleStart: number,
  through: number,
  postFillMinuteExtrema: Map<number, { low: number; high: number }>,
): { state: "READY"; position: BertoLevelState; nextCandleStart: number }
  | { state: "WAIT_DATA"; reason: string } {
  let next = nextCandleStart;
  let position = current;
  while (next + MINUTE_MS <= through) {
    const candle = candles.find((candidate) => Date.parse(candidate.timestamp) === next);
    if (!candle) {
      return {
        state: "WAIT_DATA",
        reason: `Verified native M1 trailing candle is missing at ${new Date(next).toISOString()}.`,
      };
    }
    if (Date.parse(candle.provenance.retrievedAt) < next + MINUTE_MS) {
      return {
        state: "WAIT_DATA",
        reason: `Native M1 trailing candle at ${candle.timestamp} was not retrieved after its close boundary.`,
      };
    }
    const extrema = postFillMinuteExtrema.get(next);
    if (!extrema) {
      return {
        state: "WAIT_DATA",
        reason: `No chronological post-fill executable extrema cover M1 ${candle.timestamp}.`,
      };
    }
    position = updateBertoTrailingStop(position, {
      low: extrema.low,
      high: extrema.high,
    });
    postFillMinuteExtrema.delete(next);
    next += MINUTE_MS;
  }
  return { state: "READY", position, nextCandleStart: next };
}

function quoteEvidence(
  history: BertoExecutionHistory,
  tick: BertoExecutableTick,
  accountId: string,
  symbol: string,
  quantity: number,
): VerifiedExecutionQuote {
  return {
    accountId,
    symbol,
    bid: tick.bid,
    ask: tick.ask,
    spread: tick.spread,
    slippage: tick.slippage,
    fees: Number(((tick.feesPerLot ?? tick.feesUsdPerLot!) * quantity).toFixed(8)),
    observedAt: tick.timestamp,
    provenance: {
      source: history.provenance.source,
      provider: history.provenance.provider,
      sourceId: history.provenance.sourceId,
      verified: true,
      evidence: history.provenance.evidence,
    },
  };
}

function validateReplayInput(input: BertoHistoricalExecutionInput): string | undefined {
  let settings: BertoSettings;
  try {
    settings = resolveBertoSettings(input.settings);
  } catch (error) {
    return error instanceof Error ? error.message : "Berto settings are invalid.";
  }
  if (input.symbol !== BERTO_RULES.executionSymbol
    || input.history.symbol !== BERTO_RULES.executionSymbol) {
    return `Berto execution symbol must be ${BERTO_RULES.executionSymbol}.`;
  }
  if (input.pending.state !== "PENDING_BREAKOUT"
    || !input.pending.order
    || !input.pending.firstTouchedAt) {
    return "A verified Berto pending breakout with its original touch time is required.";
  }
  const pendingOrder = input.pending.order;
  if (!positive(input.pending.price)
    || !["LONG", "SHORT"].includes(pendingOrder.direction)
    || pendingOrder.kind !== "STOP"
    || !positive(pendingOrder.entryStop)
    || !positive(pendingOrder.stopLoss)
    || !nonNegative(pendingOrder.trailingDistancePoints)
    || !Number.isFinite(pendingOrder.riskPercent)
    || pendingOrder.riskPercent !== settings.riskPercent
    || Math.abs((pendingOrder.direction === "LONG"
      ? pendingOrder.entryStop - pendingOrder.stopLoss
      : pendingOrder.stopLoss - pendingOrder.entryStop) - settings.stopPoints) > 1e-8
    || Math.abs(pendingOrder.trailingDistancePoints - settings.trailingDistancePoints) > 1e-8
    || (pendingOrder.fixedLots !== undefined && pendingOrder.fixedLots !== settings.fixedLots)
    || (pendingOrder.maximumLots !== undefined && pendingOrder.maximumLots !== settings.maximumLots)
    || (pendingOrder.stopPoints !== undefined && pendingOrder.stopPoints !== settings.stopPoints)
    || (settings.trailingDistancePoints === 0
      ? pendingOrder.takeProfit !== pendingOrder.entryStop
        - (pendingOrder.direction === "LONG" ? BERTO_RULES.breakoutPoints : -BERTO_RULES.breakoutPoints)
        + (pendingOrder.direction === "LONG" ? 30 : -30)
      : pendingOrder.takeProfit !== null)) {
    return "Berto breakout order metadata does not match its verified stop-risk rules.";
  }
  if (!nonEmpty(input.signalKey)
    || !sameSessionDate(input.sessionDate, input.pending.firstTouchedAt)
    || !["REGULAR", "HALF_DAY"].includes(input.sessionKind)) {
    return "A stable signal key and explicit New York session scope are required.";
  }
  const accountContext = input.accountContext;
  if (!accountContext
    || accountContext.verified !== true
    || accountContext.accountId !== input.accountId
    || !validCurrency(accountContext.currency)
    || !positive(accountContext.balance)
    || accountContext.balance > 1_000_000_000
    || !nonNegative(accountContext.freeMargin)
    || !isUtcIso(accountContext.timestamp)
    || Date.parse(accountContext.timestamp) > Date.parse(input.now)
    || Date.parse(input.now) - Date.parse(accountContext.timestamp) > 5 * 60_000) {
    return "A current verified account context with balance, currency, free margin, and timestamp is required; static initialCapital is not used.";
  }
  if (accountContext.currency !== "USD") {
    return "Non-USD Berto comparison is unsupported: current comparison-ledger support is limited to verified USD account currency.";
  }
  if (input.initialCapital !== undefined && !positive(input.initialCapital)) {
    return "Configured Berto experiment baseline must be a positive finite USD amount.";
  }
  const orderedTimes = [input.from, input.to, input.cycleAt, input.now].map(Date.parse);
  if (orderedTimes.some((value) => !Number.isFinite(value))
    || orderedTimes[0]! >= orderedTimes[1]!
    || orderedTimes[1]! > orderedTimes[2]!
    || orderedTimes[2]! > orderedTimes[3]!
    || Date.parse(input.pending.firstTouchedAt) < orderedTimes[0]!
    || Date.parse(input.pending.firstTouchedAt) > orderedTimes[1]!) {
    return "Berto replay timestamps must be ordered, explicit, and not future-dated.";
  }
  const history = input.history;
  if (history.accountId !== input.accountId || history.symbol !== input.symbol
    || history.sessionDate !== input.sessionDate || history.from !== input.pending.firstTouchedAt
    || history.to !== input.to) {
    return "Execution history must match the exact account, US500 symbol, session date and requested bounds.";
  }
  if (!history.provenance || history.currency !== accountContext.currency
    || !validCurrency(history.pointValueCurrency)
    || !positive(history.pointValuePerUnit)
    || !positive(history.marginRequiredPerLot)
    || history.marginVerified !== true
    || !validCurrency(history.marginCurrency)
    || (history.pointValueCurrency !== accountContext.currency
      && !validConversion(history.pointValueConversion, history.pointValueCurrency, accountContext.currency, input.now))
    || (history.marginCurrency !== accountContext.currency
      && !validConversion(history.marginConversion, history.marginCurrency, accountContext.currency, input.now))
    || (history.pointValueCurrency === accountContext.currency && history.pointValueConversion !== undefined
      && !validConversion(history.pointValueConversion, history.pointValueCurrency, accountContext.currency, input.now))
    || !positive(history.minimumLot) || !positive(history.lotStep)
    || !positive(history.maximumLot) || history.minimumLot > history.maximumLot
    || Math.abs(history.minimumLot / history.lotStep
      - Math.round(history.minimumLot / history.lotStep)) > 1e-8
    || !Number.isInteger(history.maxGapMs) || history.maxGapMs <= 0
    || history.maxGapMs > MAX_BERTO_EXECUTION_GAP_MS
    || !history.provenance.verified || !history.provenance.licensed
    || history.provenance.coverageComplete !== true
    || !nonEmpty(history.provenance.source)
    || !nonEmpty(history.provenance.provider)
    || !nonEmpty(history.provenance.sourceId)
    || !nonEmpty(history.provenance.evidence)
    || !history.provenance.sourceId.startsWith(`${input.accountId}:${input.symbol}:`)) {
    return "A verified broker contract, account-currency point value/margin, required FX evidence, and scoped licensed execution-history provenance are required.";
  }
  if (!history.ticks.length) return "The execution history contains no quotes.";
  const candleIssue = validateNativeM1Candles(input);
  if (candleIssue) return candleIssue;
  let previous = Date.parse(history.ticks[0]!.timestamp);
  if (!Number.isFinite(previous) || previous < orderedTimes[0]!
    || previous > orderedTimes[2]!) {
    return "The first execution tick has an invalid or out-of-window timestamp.";
  }
  if (previous - orderedTimes[0]! > history.maxGapMs) {
    return "Execution history starts too far after the verified signal touch.";
  }
  const seen = new Set<number>();
  for (const tick of history.ticks) {
    const time = Date.parse(tick.timestamp);
    if (!Number.isFinite(time) || time > orderedTimes[2]! || time > orderedTimes[3]!
      || time < orderedTimes[0]! || time > orderedTimes[1]!
      || seen.has(time) || time <= previous && tick !== history.ticks[0]
      || !positive(tick.bid) || !positive(tick.ask) || tick.ask < tick.bid
       || !nonNegative(tick.slippage)
       || !(nonNegative(tick.feesPerLot)
         && tick.feesCurrency === accountContext.currency
         || accountContext.currency === "USD" && nonNegative(tick.feesUsdPerLot))
      || !nonNegative(tick.spread)
      || Math.abs(tick.ask - tick.bid - tick.spread) > Math.max(1e-8, tick.spread * 1e-6)) {
      return "Execution quotes contain a duplicate, future, out-of-scope or invalid BID/ASK/cost row.";
    }
    if (tick !== history.ticks[0] && time - previous > history.maxGapMs) {
      return "Execution quote history has a gap larger than its explicitly configured limit.";
    }
    if (!sameSessionDate(input.sessionDate, tick.timestamp)
      || !withinBertoSession(tick.timestamp, input.sessionKind)) {
      return "Execution quote history leaves the explicit Berto New York session.";
    }
    seen.add(time);
    previous = time;
  }
  if (orderedTimes[1]! - previous > history.maxGapMs) {
    return "Execution quote history ends too far before its explicitly covered cycle window.";
  }
  return undefined;
}

function validateNativeM1Candles(input: BertoHistoricalExecutionInput): string | undefined {
  if (!input.nativeM1Candles.length) {
    return "Verified native M1 candles are required for closed-minute Berto trailing.";
  }
  let previous = Number.NEGATIVE_INFINITY;
  for (const candle of input.nativeM1Candles) {
    const timestamp = Date.parse(candle.timestamp);
    if (candle.accountId !== input.accountId || candle.symbol !== input.symbol
      || candle.timeframe !== "M1" || !nonEmpty(candle.brokerSymbol)
      || !isUtcIso(candle.timestamp) || timestamp % MINUTE_MS !== 0
      || timestamp <= previous || timestamp > Date.parse(input.cycleAt)
      || !sameSessionDate(input.sessionDate, candle.timestamp)
      || ![candle.open, candle.high, candle.low, candle.close, candle.volume]
        .every((value) => Number.isFinite(value) && value >= 0)
      || !positive(candle.open) || !positive(candle.high)
      || !positive(candle.low) || !positive(candle.close)
      || candle.low > Math.min(candle.open, candle.close)
      || candle.high < Math.max(candle.open, candle.close)
      || candle.low > candle.high || candle.volume < 0
      || !candle.provenance
      || candle.provenance.source !== "mt5-terminal"
      || candle.provenance.dataType !== "native-rates"
      || !isUtcIso(candle.provenance.retrievedAt)) {
      return "Native M1 bars must be ordered, account/symbol-bound, verified MT5 bid OHLC with valid UTC scope.";
    }
    previous = timestamp;
  }
  return undefined;
}

function nySessionBoundary(
  sessionDate: string,
  kind: "REGULAR" | "HALF_DAY",
): number {
  const [year, month, day] = sessionDate.split("-").map(Number);
  const sampleUtc = Date.UTC(year!, month! - 1, day!, 12, 0, 0);
  const localParts = NEW_YORK_DATE_FORMATTER.formatToParts(new Date(sampleUtc));
  const timeParts = NEW_YORK_TIME_FORMATTER.formatToParts(new Date(sampleUtc));
  const localDateText = `${localParts.find((part) => part.type === "year")!.value}-`
    + `${localParts.find((part) => part.type === "month")!.value}-`
    + `${localParts.find((part) => part.type === "day")!.value}`;
  const [localYear, localMonth, localDay] = localDateText.split("-").map(Number);
  const localHour = Number(timeParts.find((part) => part.type === "hour")?.value);
  const localMinute = Number(timeParts.find((part) => part.type === "minute")?.value);
  const offset = sampleUtc - Date.UTC(localYear!, localMonth! - 1, localDay!, localHour, localMinute);
  const forcedMinute = kind === "HALF_DAY" ? 775 : 955;
  const targetLocal = Date.UTC(
    year!,
    month! - 1,
    day!,
    Math.floor(forcedMinute / 60),
    forcedMinute % 60,
  );
  return targetLocal + offset;
}

function withinBertoSession(timestamp: string, kind: "REGULAR" | "HALF_DAY"): boolean {
  const value = nyMinute(timestamp);
  return value >= 570 && value <= (kind === "HALF_DAY" ? 775 : 955);
}

function sameSessionDate(sessionDate: string, timestamp: string): boolean {
  if (!isUtcIso(timestamp)) return false;
  const dateParts = NEW_YORK_DATE_FORMATTER.formatToParts(new Date(timestamp));
  const year = dateParts.find((part) => part.type === "year")?.value;
  const month = dateParts.find((part) => part.type === "month")?.value;
  const day = dateParts.find((part) => part.type === "day")?.value;
  return `${year}-${month}-${day}` === sessionDate;
}

function nyMinute(timestamp: string): number {
  const parts = NEW_YORK_TIME_FORMATTER.formatToParts(new Date(timestamp));
  return Number(parts.find((part) => part.type === "hour")?.value) * 60
    + Number(parts.find((part) => part.type === "minute")?.value);
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function nonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function configuredExperimentInitialCapital(): number {
  const configured = Number(process.env["STRATEGY_LAB_INITIAL_CAPITAL"]);
  return Number.isFinite(configured) && configured > 0 ? configured : 5_000;
}

function validCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

function isUtcIso(value: unknown): value is string {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}