/**
 * Presentation-only retention of the last individually verified numeric metrics.
 * Retained values are UI evidence for the owner; they are never fed back into
 * trading, risk, authorization or activation logic.
 */

export type MetricSample = {
  /** Current verified value; null/undefined/non-finite means "not current". */
  value: number | null | undefined;
  /** Source clock of the value (quote/observation/ledger time), never polling time. */
  at: string | null | undefined;
  /** Semantic identity of the measured thing (e.g. open position ids). A change discards retention. */
  epoch?: string | null;
  /**
   * False when the value is finite but not verified as current (old source clock,
   * report cause, read failure). Defaults to true. A noncurrent finite value is shown
   * stale with its own source time, never as fresh.
   */
  current?: boolean;
};

/** Price/mark currency gate: source clock within maxAgeMs (default executable 10 s), no cause, no read failure. */
export function isSourceCurrent(at: string | null | undefined, now: number,
  opts: { maxAgeMs?: number; blocked?: boolean } = {}): boolean {
  if (opts.blocked || !at) return false;
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  return age >= -1000 && age <= (opts.maxAgeMs ?? 10_000);
}

const validTime = (at: string | null | undefined): at is string => !!at && Number.isFinite(Date.parse(at));

export type StoredMetric = { value: number; at: string | null; epoch: string | null };
export type RetentionState = { scope: string; metrics: Record<string, StoredMetric> };
export type MetricView = { value: number; at: string | null; stale: boolean };
export type RetentionView = Record<string, MetricView | undefined>;

export const RETENTION_STORAGE_PREFIX = "vector.metricRetention.v1:";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Builds the isolation scope. Returns null when identity is not trustworthy
 * (no owner, bot or channel): in that case nothing is retained or shown.
 * `fingerprint` carries reset evidence (capital, start time, currency, account).
 */
export function retentionScope(owner: string | null | undefined, bot: string, channel: string,
  fingerprint: Array<string | number | null | undefined>): string | null {
  if (!owner || !bot || !channel) return null;
  const fp = fingerprint.map((x) => x == null ? "~" : String(x)).join(",");
  return `${owner}|${bot}|${channel}|${fp}`;
}

/** Prefix shared by every scope of one owner/bot/channel (used to recover after read failures). */
export function retentionScopePrefix(owner: string | null | undefined, bot: string, channel: string): string | null {
  return owner && bot && channel ? `${owner}|${bot}|${channel}|` : null;
}

/**
 * Pure merge. `samples === null` means the read failed: every stored metric is shown stale.
 * A null sample keeps the stored value as stale only if the epoch is unchanged.
 * A scope change discards everything (identity change, capital/account reset).
 */
export function mergeMetrics(prev: RetentionState | null | undefined, scope: string,
  samples: Record<string, MetricSample> | null): { state: RetentionState; view: RetentionView } {
  const base = prev && prev.scope === scope ? prev.metrics : {};
  const metrics: Record<string, StoredMetric> = {};
  const view: RetentionView = {};
  if (samples === null) {
    for (const [k, m] of Object.entries(base)) {
      metrics[k] = m;
      view[k] = { value: m.value, at: m.at, stale: true };
    }
    return { state: { scope, metrics }, view };
  }
  for (const [k, s] of Object.entries(samples)) {
    const epoch = s.epoch ?? null;
    const old = base[k] && base[k].epoch === epoch ? base[k] : undefined;
    if (finite(s.value) && s.current !== false) {
      const at = s.at ?? null;
      metrics[k] = { value: s.value, at, epoch };
      view[k] = { value: s.value, at, stale: false };
      continue;
    }
    if (finite(s.value) && validTime(s.at)) {
      // Historic server value with a valid source time: shown stale, newest source time wins.
      const useOld = old && validTime(old.at) && Date.parse(old.at) > Date.parse(s.at);
      const m = useOld ? old : { value: s.value, at: s.at, epoch };
      metrics[k] = m;
      view[k] = { value: m.value, at: m.at, stale: true };
      continue;
    }
    if (old) {
      metrics[k] = old;
      view[k] = { value: old.value, at: old.at, stale: true };
    }
  }
  return { state: { scope, metrics }, view };
}

export function metricValue(view: RetentionView, key: string): number | null {
  return view[key]?.value ?? null;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function storage(): StorageLike | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}

function validState(raw: unknown, scope: string): RetentionState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { scope?: unknown; metrics?: unknown };
  if (r.scope !== scope || !r.metrics || typeof r.metrics !== "object") return null;
  const metrics: Record<string, StoredMetric> = {};
  for (const [k, v] of Object.entries(r.metrics as Record<string, unknown>)) {
    const m = v as Partial<StoredMetric> | null;
    if (!m || !finite(m.value)) continue;
    metrics[k] = { value: m.value, at: typeof m.at === "string" ? m.at : null,
      epoch: typeof m.epoch === "string" ? m.epoch : null };
  }
  return { scope, metrics };
}

/** Removes every entry that does not belong to `owner` (identity change). */
export function purgeOtherOwners(owner: string, store: StorageLike | null = storage()): void {
  if (!store) return;
  const drop: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(RETENTION_STORAGE_PREFIX) && !k.startsWith(`${RETENTION_STORAGE_PREFIX}${owner}|`)) drop.push(k);
  }
  drop.forEach((k) => store.removeItem(k));
}

/** Keeps one scope per owner/bot/channel: a reset fingerprint replaces, never coexists. */
export function saveRetention(state: RetentionState, store: StorageLike | null = storage()): void {
  if (!store) return;
  const parts = state.scope.split("|");
  const prefix = `${RETENTION_STORAGE_PREFIX}${parts.slice(0, 3).join("|")}|`;
  const drop: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(prefix) && k !== RETENTION_STORAGE_PREFIX + state.scope) drop.push(k);
  }
  drop.forEach((k) => store.removeItem(k));
  try { store.setItem(RETENTION_STORAGE_PREFIX + state.scope, JSON.stringify(state)); } catch { /* quota: UI only */ }
}

export function loadRetention(scope: string, store: StorageLike | null = storage()): RetentionState | null {
  if (!store) return null;
  try {
    const raw = store.getItem(RETENTION_STORAGE_PREFIX + scope);
    return raw ? validState(JSON.parse(raw), scope) : null;
  } catch { return null; }
}

/** Finds the single stored scope for owner/bot/channel (read failed, fingerprint unknown). */
export function findStoredScope(prefix: string, store: StorageLike | null = storage()): string | null {
  if (!store) return null;
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(RETENTION_STORAGE_PREFIX + prefix)) return k.slice(RETENTION_STORAGE_PREFIX.length);
  }
  return null;
}
