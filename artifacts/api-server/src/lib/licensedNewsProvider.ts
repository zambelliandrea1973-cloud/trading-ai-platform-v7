import type { NewsItem, NewsSource } from "../routes/trading";

export type LicensedNewsProvider = {
  id: string;
  label: string;
  endpoint: string;
  citationHosts: string[];
  /** Confirmation of rights for this app's processing/display, not a website subscription. */
  usageRightsConfirmed: boolean;
  authorization?: string;
};
let selected: LicensedNewsProvider | null = null;
const WIRES: Record<string, string> = { "ansa.it": "ansa", "reuters.com": "reuters", "apnews.com": "ap" };
function https(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash || url.search) {
    throw new Error("Licensed news endpoint/citation must use HTTPS without credentials or query parameters.");
  }
  return url;
}
function validate(config: LicensedNewsProvider): void {
  https(config.endpoint);
  if (!config.usageRightsConfirmed || !/^[a-z0-9-]{1,80}$/.test(config.id)
    || !config.label || !config.citationHosts.length
    || config.citationHosts.some(host => !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(host))) {
    throw new Error("Licensed news requires explicitly confirmed usage rights and publisher host allowlists.");
  }
}
/** Server-side provisioning seam for the later paid integration. Disabled on startup. */
export function configureLicensedNewsProvider(config: LicensedNewsProvider | null): void {
  if (config) validate(config);
  selected = config ? { ...config, citationHosts: [...config.citationHosts] } : null;
}
export function licensedNewsConfigured(): boolean { return selected !== null; }
export async function fetchSelectedLicensedNews(): Promise<{ items: NewsItem[]; source: NewsSource } | null> {
  return selected ? fetchLicensedNewsProvider(selected) : null;
}

export async function fetchLicensedNewsProvider(config: LicensedNewsProvider, fetcher = fetch, now = Date.now()):
Promise<{ items: NewsItem[]; source: NewsSource }> {
  validate(config);
  const endpoint = https(config.endpoint);
  const source: NewsSource = { id: config.id, label: config.label, homepageUrl: endpoint.origin,
    status: "degraded", kind: "live", itemCount: 0, lastCheckedAt: new Date(now).toISOString() };
  try {
    const response = await fetcher(endpoint, { redirect: "error", signal: AbortSignal.timeout(5_000),
      headers: { accept: "application/json", ...(config.authorization ? { authorization: config.authorization } : {}) } });
    if (!response.ok || (response.url && response.url !== endpoint.href) || !response.body) return { items: [], source };
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 512_000) { await reader.cancel(); throw new Error("Licensed feed exceeds its body limit."); }
        chunks.push(part.value);
      }
    } finally { reader.releaseLock(); }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (!Array.isArray(payload?.items) || payload.items.length > 100) return { items: [], source };
    const items: NewsItem[] = [];
    for (const item of payload.items) {
      if (!item || typeof item.id !== "string" || item.id.length > 150
        || typeof item.title !== "string" || !item.title || item.title.length > 500
        || typeof item.summary !== "string" || item.summary.length > 4_000
        || typeof item.canonicalUrl !== "string" || typeof item.publishedAt !== "string"
        || !Array.isArray(item.symbols) || !item.symbols.length || item.symbols.length > 20
        || item.symbols.some((symbol: unknown) => typeof symbol !== "string" || !/^[A-Za-z0-9/ ._-]{1,30}$/.test(symbol as string))
        || !["supportive", "adverse", "neutral"].includes(item.sentiment)) continue;
      const citation = https(item.canonicalUrl);
      if (citation.pathname === "/" || !config.citationHosts.some(host => citation.hostname === host || citation.hostname.endsWith(`.${host}`))) continue;
      const publication = Date.parse(item.publishedAt);
      if (!Number.isFinite(publication) || publication > now || now - publication > 6 * 60 * 60_000) continue;
      const wireHost = Object.keys(WIRES).find(host => citation.hostname === host || citation.hostname.endsWith(`.${host}`));
      const originId = typeof item.origin?.sourceId === "string" && Object.values(WIRES).includes(item.origin.sourceId)
        ? `wire:${item.origin.sourceId}` : `publisher:${citation.hostname}`;
      const original = item.origin?.kind === "AGENCY_ORIGINAL" && wireHost !== undefined
        && originId === `wire:${WIRES[wireHost]}`;
      items.push({ id: `${config.id}:${item.id}`, title: item.title, summary: item.summary,
        canonicalUrl: citation.href, publishedAt: new Date(publication).toISOString(),
        sourceId: `publisher:${citation.hostname}`, source: config.label, symbols: item.symbols,
        originSourceId: originId, agencyOriginalVerified: original, sentiment: item.sentiment,
        ...(typeof item.origin?.eventId === "string" && /^[A-Za-z0-9:._-]{1,150}$/.test(item.origin.eventId)
          ? { eventKey: `${originId}:${item.origin.eventId}` } : {}),
        theme: "licensed-publisher", horizon: "short", relevance: 80,
        analysis: original
          ? "Original agency dispatch: licensed provider provenance and agency article domain verified. Single original source, not multiple independent confirmations. Publication time retained."
          : "Licensed publisher report; declared syndication origin retained. Preview content remains expectations, not released results.",
        verification: { status: "standalone", relatedItemIds: [], sourceCount: 1 } });
    }
    return { items, source: { ...source, status: items.length ? "live" : "degraded", itemCount: items.length } };
  } catch {
    // Never return exception text that could expose provider endpoints or authorization.
    return { items: [], source };
  }
}
