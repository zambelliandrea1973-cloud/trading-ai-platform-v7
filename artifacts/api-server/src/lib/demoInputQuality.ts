export type InputQualityIssueCode =
  | "MISSING"
  | "INVALID_TIMESTAMP"
  | "STALE"
  | "FUTURE"
  | "DUPLICATE"
  | "GAP"
  | "SYMBOL_MISMATCH"
  | "CLOSED_MARKET"
  | "UNVERIFIED_PROVENANCE"
  | "TIMEFRAME_MISMATCH";

export interface InputProvenance {
  source: string;
  provider: string;
  sourceId: string;
  verified: boolean;
  evidence?: string;
  publishedAt?: string;
  sessionDate?: string;
  timeframe?: string;
}

export interface InputObservation {
  timestamp: string;
  symbol?: string;
}

export interface DemoQualityInput<T = unknown> {
  value: T;
  source: string;
  symbol?: string;
  observedAt: string;
  provenance: InputProvenance;
  observations?: InputObservation[];
}

export interface DemoInputRequirement {
  required: boolean;
  expectedSymbol?: string;
  maxAgeMs?: number;
  requiresOpenMarket?: boolean;
  expectedIntervalMs?: number;
  expectedTimeframe?: string;
}

export interface DemoInputQualityIssue {
  input: string;
  source?: string;
  code: InputQualityIssueCode;
  message: string;
}

export interface DemoSourceUpdate {
  latestUpdateAt: string | null;
  ageMs: number | null;
  stale: boolean;
}

export interface DemoInputQualityResult {
  state: "READY" | "WAIT_DATA";
  ready: boolean;
  issues: DemoInputQualityIssue[];
  missingOptional: string[];
  latestUpdatesBySource: Record<string, DemoSourceUpdate>;
}

export interface EvaluateDemoInputQualityOptions {
  inputs: Record<string, DemoQualityInput | undefined>;
  requirements: Record<string, DemoInputRequirement>;
  now: string | Date;
  marketOpen?: boolean;
}

/**
 * Shared fail-closed input gate for demo schedulers. It checks supplied values
 * and provenance only; it does not create signals, scores, quotes, or candles.
 */
export function evaluateDemoInputQuality(
  options: EvaluateDemoInputQualityOptions,
): DemoInputQualityResult {
  const nowMs = options.now instanceof Date
    ? options.now.getTime()
    : Date.parse(options.now);
  const issues: DemoInputQualityIssue[] = [];
  const missingOptional: string[] = [];
  const sourceLatest = new Map<string, { at: number; text: string; maxAgeMs?: number }>();
  if (!Number.isFinite(nowMs)) {
    issues.push({
      input: "clock",
      code: "INVALID_TIMESTAMP",
      message: "A valid quality-gate clock timestamp is required.",
    });
  }

  for (const [name, requirement] of Object.entries(options.requirements)) {
    const input = options.inputs[name];
    if (!input) {
      if (requirement.required) {
        issues.push({ input: name, code: "MISSING", message: `Required input '${name}' is missing.` });
      } else {
        missingOptional.push(name);
      }
      continue;
    }

    const observedMs = Date.parse(input.observedAt);
    if (!Number.isFinite(observedMs)) {
      issues.push({
        input: name,
        source: input.source,
        code: "INVALID_TIMESTAMP",
        message: `Input '${name}' has an invalid observedAt timestamp.`,
      });
    } else {
      const ageMs = nowMs - observedMs;
      if (observedMs > nowMs) {
        issues.push({ input: name, source: input.source, code: "FUTURE", message: `Input '${name}' is timestamped in the future.` });
      } else if (requirement.maxAgeMs !== undefined && ageMs > requirement.maxAgeMs) {
        issues.push({ input: name, source: input.source, code: "STALE", message: `Input '${name}' is older than its ${requirement.maxAgeMs}ms freshness limit.` });
      }
      const previous = sourceLatest.get(input.source);
      if (!previous || observedMs > previous.at) {
        sourceLatest.set(input.source, {
          at: observedMs,
          text: input.observedAt,
          ...(requirement.maxAgeMs === undefined
            ? { maxAgeMs: previous?.maxAgeMs }
            : { maxAgeMs: previous?.maxAgeMs === undefined
              ? requirement.maxAgeMs
              : Math.min(previous.maxAgeMs, requirement.maxAgeMs) }),
        });
      } else if (requirement.maxAgeMs !== undefined && previous.maxAgeMs !== undefined) {
        previous.maxAgeMs = Math.min(previous.maxAgeMs, requirement.maxAgeMs);
      } else if (requirement.maxAgeMs !== undefined) {
        previous.maxAgeMs = requirement.maxAgeMs;
      }
    }

    if (!input.provenance
      || input.provenance.verified !== true
      || !nonEmpty(input.provenance.source)
      || !nonEmpty(input.provenance.provider)
      || !nonEmpty(input.provenance.sourceId)
      || !nonEmpty(input.provenance.evidence)) {
      issues.push({
        input: name,
        source: input.source,
        code: "UNVERIFIED_PROVENANCE",
        message: `Input '${name}' is missing verified source provenance and evidence.`,
      });
    }
    if (requirement.expectedSymbol && input.symbol !== requirement.expectedSymbol) {
      issues.push({
        input: name,
        source: input.source,
        code: "SYMBOL_MISMATCH",
        message: `Input '${name}' symbol does not match ${requirement.expectedSymbol}.`,
      });
    }
    if (requirement.expectedTimeframe
      && input.provenance?.timeframe !== requirement.expectedTimeframe) {
      issues.push({
        input: name,
        source: input.source,
        code: "TIMEFRAME_MISMATCH",
        message: `Input '${name}' timeframe does not match ${requirement.expectedTimeframe}.`,
      });
    }
    if (requirement.requiresOpenMarket && options.marketOpen !== true) {
      issues.push({
        input: name,
        source: input.source,
        code: "CLOSED_MARKET",
        message: `Input '${name}' requires an open market.`,
      });
    }

    if (requirement.expectedIntervalMs !== undefined && !input.observations) {
      issues.push({
        input: name,
        source: input.source,
        code: "GAP",
        message: `Input '${name}' has no observations for its required interval check.`,
      });
    }
    if (requirement.expectedIntervalMs !== undefined && input.observations) {
      const observations = [...input.observations]
        .map((observation) => ({ ...observation, at: Date.parse(observation.timestamp) }))
        .sort((left, right) => left.at - right.at);
      const seen = new Set<number>();
      for (const observation of observations) {
        if (!Number.isFinite(observation.at)) {
          issues.push({
            input: name,
            source: input.source,
            code: "INVALID_TIMESTAMP",
            message: `Input '${name}' contains an invalid observation timestamp.`,
          });
          continue;
        }
        if (observation.at > nowMs) {
          issues.push({
            input: name,
            source: input.source,
            code: "FUTURE",
            message: `Input '${name}' contains a future observation.`,
          });
        }
        if (seen.has(observation.at)) {
          issues.push({
            input: name,
            source: input.source,
            code: "DUPLICATE",
            message: `Input '${name}' contains duplicate observations.`,
          });
        }
        seen.add(observation.at);
        if (requirement.expectedSymbol && observation.symbol !== requirement.expectedSymbol) {
          issues.push({
            input: name,
            source: input.source,
            code: "SYMBOL_MISMATCH",
            message: `An observation in '${name}' does not match ${requirement.expectedSymbol}.`,
          });
        }
      }
      for (let index = 1; index < observations.length; index += 1) {
        const delta = observations[index]!.at - observations[index - 1]!.at;
        if (delta > requirement.expectedIntervalMs) {
          issues.push({
            input: name,
            source: input.source,
            code: "GAP",
            message: `Input '${name}' has a gap larger than ${requirement.expectedIntervalMs}ms.`,
          });
          break;
        }
      }
    }
  }

  const latestUpdatesBySource: Record<string, DemoSourceUpdate> = {};
  for (const [source, latest] of sourceLatest) {
    const ageMs = nowMs - latest.at;
    latestUpdatesBySource[source] = {
      latestUpdateAt: latest.text,
      ageMs,
      stale: ageMs < 0 || (latest.maxAgeMs !== undefined && ageMs > latest.maxAgeMs),
    };
  }

  return {
    state: issues.length ? "WAIT_DATA" : "READY",
    ready: issues.length === 0,
    issues,
    missingOptional,
    latestUpdatesBySource,
  };
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}