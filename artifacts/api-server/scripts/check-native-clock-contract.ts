import assert from "node:assert/strict";
import { GetMt5ReadVerificationResponse, VerifyMt5ReadsResponse } from "@workspace/api-zod";

// Response validation strips unknown keys. A stale generated schema must fail
// the build instead of silently removing qualified UTC/Axi/Rome information.
const report = {
  deviceId: "contract-check-only",
  checkedAt: new Date("2026-10-06T10:04:37.645Z"),
  reason: "verified" as const,
  accountVerified: true,
  candlesVerified: true,
  candleCount: 20,
  latestCandleAt: "2026-10-06T10:03:00.000Z",
  clockAligned: true,
  latestCandleAxiAt: "2026-10-06T13:03:00.000+03:00",
  latestCandleRomeAt: "2026-10-06T12:03:00.000+02:00",
  latestClose: 7788.61,
  readOnly: true as const,
  liveEnabled: false as const,
};

for (const schema of [GetMt5ReadVerificationResponse, VerifyMt5ReadsResponse]) {
  assert.deepEqual(schema.parse({ report }).report, report,
    "Stale MT5 response contract: regenerate the API schemas before building.");
  const unqualified = { ...report, reason: "clock_unverified", candlesVerified: false,
    candleCount: 0, clockAligned: false, latestCandleAt: null, latestCandleAxiAt: null,
    latestCandleRomeAt: null, latestClose: null };
  assert.deepEqual(schema.parse({ report: unqualified }).report, unqualified);
  assert.deepEqual(schema.parse({ report: null }), { report: null });
}
console.log("MT5 response contract preserves UTC/Axi/Rome qualification.");
