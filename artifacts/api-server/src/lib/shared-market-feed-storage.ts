import type { Mt5SharedMarketFeed } from "@workspace/db";
import { assembleBroadcastPayload, type MarketBroadcastSample } from "./shared-market-feed-contract";

type Document = Record<string, unknown>;
const document = (raw: unknown): raw is Document =>
  !!raw && typeof raw === "object" && !Array.isArray(raw);
const versionPattern = /^[a-f0-9]{64}$/;

export type PublicationMetadata = {
  payload: unknown;
  historyVersion: string | null;
  hasHistory: boolean;
  fallbackHistory: boolean;
};
export type StoredMarketPayload = {
  payload: Document;
  history?: Document;
  historyVersion: string | null;
  fallbackHistory: boolean;
  restoreHistory: boolean;
};

/** Ordinary data conversion, not DDL: legacy samples stay readable on Publish. */
export function splitMarketPayload(raw: unknown): StoredMarketPayload {
  if (!document(raw)) throw new Error("WAIT_SHARED_FEED: campione MT5 mancante.");
  const { bars, broadcastHistoryBars, broadcastHistoryVersion, ...payload } = raw;
  const acknowledged = typeof broadcastHistoryVersion === "string" && versionPattern.test(broadcastHistoryVersion)
    ? broadcastHistoryVersion : null;
  return {
    payload,
    history: document(bars) ? { bars, ...(acknowledged && document(broadcastHistoryBars) ? { broadcastHistoryBars } : {}) } : undefined,
    historyVersion: acknowledged,
    fallbackHistory: !!acknowledged && document(broadcastHistoryBars),
    restoreHistory: false,
  };
}

/** Metadata-only quote patches: no fetching, cloning or serializing candle arrays. */
export function prepareMarketBroadcast(path: string, previous: PublicationMetadata,
  sample: MarketBroadcastSample): StoredMarketPayload {
  if (path === "simulation/inventory") {
    return { payload: assembleBroadcastPayload(path, previous.payload, sample),
      historyVersion: null, fallbackHistory: false, restoreHistory: false };
  }
  if (!document(sample.payload)) throw new Error("WAIT_SHARED_FEED: pubblicazione Axi senza campione.");
  const { broadcastHistoryBars: _reservedBars, broadcastHistoryVersion: _reservedVersion, ...data } = sample.payload;
  if (sample.baseHistoryVersion) {
    const legacy = document(previous.payload) ? previous.payload : {};
    const acknowledged = previous.hasHistory ? previous.historyVersion : legacy.broadcastHistoryVersion;
    const legacyBars = legacy.broadcastHistoryBars ?? legacy.bars;
    if (sample.historyVersion || "bars" in data || acknowledged !== sample.baseHistoryVersion ||
      !versionPattern.test(sample.baseHistoryVersion) || (!previous.hasHistory && !document(legacyBars))) {
      throw new Error("WAIT_SHARED_FEED: storico comune da ripubblicare integralmente.");
    }
    return {
      payload: data,
      // Move a legacy sample once, using the exact history acknowledged by the PC.
      ...(!previous.hasHistory ? { history: { bars: legacyBars } } : {}),
      historyVersion: sample.baseHistoryVersion,
      fallbackHistory: false,
      restoreHistory: previous.hasHistory && previous.fallbackHistory,
    };
  }
  if (!sample.historyVersion || !versionPattern.test(sample.historyVersion) || !document(data.bars)) {
    throw new Error("WAIT_SHARED_FEED: storico nativo completo e versione richiesti.");
  }
  return splitMarketPayload({ ...data, broadcastHistoryVersion: sample.historyVersion });
}

/** Reassemble one atomic row snapshot only for consumers; never refresh clocks. */
export function hydrateMarketFeed<T extends Pick<Mt5SharedMarketFeed, "payload" | "history" | "historyVersion">>(row: T): T {
  if (!document(row.history) || !document(row.payload)) return row;
  // During a rolling Publish an older instance may still write full payloads.
  // Its self-contained history wins over columns left by a previous new writer.
  if ("bars" in row.payload) return row;
  const payload: Document = { ...row.payload, bars: row.history.bars };
  if (row.historyVersion) payload.broadcastHistoryVersion = row.historyVersion;
  if (document(row.history.broadcastHistoryBars)) payload.broadcastHistoryBars = row.history.broadcastHistoryBars;
  return { ...row, payload };
}
