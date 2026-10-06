import assert from "node:assert/strict";
import test from "node:test";
import { configureLicensedNewsProvider, fetchLicensedNewsProvider, licensedNewsConfigured,
  type LicensedNewsProvider } from "../src/lib/licensedNewsProvider";
import { annotateNews, currentNewsVersions, discardNewsContent, privateNewsMetadata, snapshotFrom } from "../src/routes/trading";
import { verifiedCurrentNews } from "../src/lib/fiveBrainsFeeds";

const now = Date.parse("2026-10-06T12:00:00Z");
const config: LicensedNewsProvider = { id: "licensed-test", label: "Licensed test provider",
  endpoint: "https://provider.example/news", citationHosts: ["ansa.it", "paper.example"],
  usageRightsConfirmed: true, authorization: "Bearer test-only" };
const article = { id: "one", title: "Flash: US500 gains", summary: "Agency dispatch",
  canonicalUrl: "https://www.ansa.it/english/news/test.html", publishedAt: new Date(now - 60_000).toISOString(),
  symbols: ["US500"], sentiment: "supportive", origin: { kind: "AGENCY_ORIGINAL", sourceId: "ansa" } };

test("professional news is disabled by default and requires explicit usage rights before any network call", async () => {
  assert.equal(licensedNewsConfigured(), false);
  assert.throws(() => configureLicensedNewsProvider({ ...config, usageRightsConfirmed: false }), /usage rights/);
  await assert.rejects(fetchLicensedNewsProvider({ ...config, endpoint: "https://provider.example/news?token=test" }), /HTTPS/);
  assert.equal(licensedNewsConfigured(), false);
});

test("licensed original agency clock/domain/provenance qualify a primary dispatch without inventing a second confirmation", async () => {
  const result = await fetchLicensedNewsProvider(config, async (_input, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer test-only");
    return Response.json({ items: [article] });
  }, now);
  assert.equal(result.source.status, "live");
  assert.equal(result.items[0]?.agencyOriginalVerified, true);
  assert.equal(result.items[0]?.originSourceId, "wire:ansa");
  assert.equal(result.items[0]?.verification.sourceCount, 1);
  assert.equal(result.items[0]?.verification.status, "standalone");
  assert.equal(verifiedCurrentNews(result.items, "US500", now).length, 1);
});

test("syndicated agency copies are not independent confirmations, and cannot impersonate an original agency article", async () => {
  const result = await fetchLicensedNewsProvider(config, async () => Response.json({ items: [
    { ...article, id: "copy-one", canonicalUrl: "https://paper.example/one" },
    { ...article, id: "copy-two", canonicalUrl: "https://other.paper.example/two" },
  ] }), now);
  assert.ok(result.items.every(item => item.agencyOriginalVerified === false));
  const annotated = annotateNews(result.items);
  assert.ok(annotated.items.every(item => item.verification.sourceCount === 1));
  assert.equal(verifiedCurrentNews(annotated.items, "US500", now).length, 0);
});

test("expired/future publications, off-domain citations, redirects, oversized bodies and transport errors fail closed", async () => {
  for (const invalid of [
    { ...article, publishedAt: "2026-10-07T12:00:00Z" },
    { ...article, publishedAt: "2026-10-05T12:00:00Z" },
    { ...article, canonicalUrl: "https://impostor.example/article" },
  ]) {
    assert.equal((await fetchLicensedNewsProvider(config, async () => Response.json({ items: [invalid] }), now)).items.length, 0);
  }
  for (const fetcher of [
    async () => new Response("", { status: 302 }),
    async () => new Response("x".repeat(512_001)),
    async () => { throw new Error("credentials must never appear in output"); },
  ]) {
    const result = await fetchLicensedNewsProvider(config, fetcher, now);
    assert.equal(result.source.status, "degraded");
    assert.equal(result.items.length, 0);
    assert.ok(!JSON.stringify(result).includes("Bearer"));
  }
});

test("source content is never exposed as public news metadata and is discarded after interpretation", async () => {
  const result = await fetchLicensedNewsProvider(config, async () => Response.json({ items: [article] }), now);
  const snapshot = snapshotFrom(result.items, [result.source], "en");
  const metadata = privateNewsMetadata(snapshot, "en");
  assert.deepEqual(metadata.items, []);
  assert.deepEqual(metadata.conflicts, []);
  assert.deepEqual(metadata.duplicates, []);
  assert.ok(!JSON.stringify(metadata).includes(article.title));
  assert.ok(!JSON.stringify(metadata).includes(article.summary));
  assert.equal(snapshot.items.length, 0);
  discardNewsContent(snapshot); // repeat disposal is safe
});

test("expired and explicitly superseded versions disappear without erasing other events on the same broad theme", async () => {
  const result = await fetchLicensedNewsProvider(config, async () => Response.json({ items: [article] }), now);
  const base = result.items[0]!;
  const old = { ...base, id: "old", eventKey: "wire:ansa:cpi-october", publishedAt: new Date(now - 30 * 60_000).toISOString() };
  const newer = { ...base, id: "new", eventKey: old.eventKey, canonicalUrl: "https://www.ansa.it/update.html" };
  const other = { ...base, id: "other", eventKey: "wire:ansa:employment-november", canonicalUrl: "https://www.ansa.it/other.html" };
  const expired = { ...base, id: "expired", eventKey: "old-event", publishedAt: new Date(now - 7 * 60 * 60_000).toISOString() };
  assert.deepEqual(currentNewsVersions([old, newer, other, expired], now).map(item => item.id), ["new", "other"]);
  const copy = { ...newer, id: "newspaper-copy", sourceId: "publisher:paper.example",
    agencyOriginalVerified: false };
  assert.deepEqual(currentNewsVersions([old, copy], now).map(item => item.id), ["old", "newspaper-copy"]);
});
