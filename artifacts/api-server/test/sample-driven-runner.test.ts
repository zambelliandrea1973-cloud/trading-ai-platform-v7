import assert from "node:assert/strict";
import test from "node:test";
import { createSampleDrivenRunner, paperConsumerRetryAt } from "../src/lib/sample-driven-runner";

test("a burst of sample events during evaluation causes one further pass, never overlapping work", async () => {
  let release!: () => void, passes = 0, active = 0, peak = 0, revision = 0;
  const evaluated: number[] = [];
  const gate = new Promise<void>(resolve => { release = resolve; });
  const wake = createSampleDrivenRunner(async () => {
    active++; peak = Math.max(peak, active);
    evaluated.push(revision);
    if (++passes === 1) await gate;
    active--;
  }, error => { throw error; });
  const first = wake();
  revision = 1;
  await Promise.all(Array.from({ length: 10 }, () => wake()));
  assert.equal(passes, 1);
  release();
  await first;
  assert.deepEqual(evaluated, [0, 1], "the new sample must not disappear behind the previous cycle");
  assert.equal(peak, 1);
  await wake();
  assert.equal(passes, 3, "periodic recovery remains possible without a local sample event");
});

test("a sample arriving during a failed pass is still processed and later wakes remain usable", async () => {
  let release!: () => void, passes = 0;
  const errors: unknown[] = [];
  const gate = new Promise<void>(resolve => { release = resolve; });
  const wake = createSampleDrivenRunner(async () => {
    if (++passes === 1) { await gate; throw new Error("temporary store failure"); }
  }, error => { errors.push(error); });
  const first = wake();
  await wake();
  release();
  await first;
  assert.equal(passes, 2);
  assert.equal(errors.length, 1);
  await wake();
  assert.equal(passes, 3);
});

test("shared-store waits release cooldown immediately, while real errors retain the existing retry delay", () => {
  const now = Date.parse("2026-11-03T16:43:00Z");
  for (const reason of [
    "WAIT_SHARED_FEED: attendo il primo aggiornamento comune verificato.",
    "WAIT_SHARED_FEED: ultima acquisizione non riuscita: Outbound bridge response timed out.",
    "WAIT_SHARED_FEED: campione scaduto; tick Axi richiesto entro 5 secondi.",
  ]) assert.equal(paperConsumerRetryAt(reason, now), null);
  for (const reason of ["WAIT_QUOTE: scaduta", "WAIT_MAPPING: simbolo ambiguo", "Permesso BERTO richiesto."]) {
    assert.equal(paperConsumerRetryAt(reason, now)?.getTime(), now + 15000);
  }
});
