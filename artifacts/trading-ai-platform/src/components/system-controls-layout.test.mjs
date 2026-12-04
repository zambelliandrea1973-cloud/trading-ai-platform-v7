import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("MT4 and MT5 verification controls share the first row before any PC lists", () => {
  const source = readFileSync(new URL("../pages/platform.tsx", import.meta.url), "utf8");
  const system = source.slice(source.indexOf("export function SystemPage()"));
  const checks = system.indexOf('data-testid="system-terminal-read-verifications"');
  const bridges = system.indexOf('data-testid="system-bridge-panels"');
  const mt5 = system.indexOf("<Mt5ReadVerification", checks);
  const mt4 = system.indexOf("<BertoMt4ConnectionPanel", checks);
  assert.ok(checks > 0 && mt5 > checks && mt4 > mt5 && bridges > mt4);
  assert.match(system.slice(0, checks), /items-stretch[^"]*md:grid-cols-2/);
  assert.match(system.slice(bridges), /<Mt5OutboundPanel compact showReadVerification=\{false\}/);
});
