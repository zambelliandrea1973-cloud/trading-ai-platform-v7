import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { Andrea10Report } from "@workspace/api-client-react";
import { ControlPanel } from "../pages/andrea10";

function controls(stale = false, allowed = true) {
  const html = renderToStaticMarkup(<ControlPanel
    report={{ mode: "OFF", demoAllowed: allowed } as Andrea10Report}
    t={key => key} commission="5" slippage="2" setCommission={() => {}}
    setSlippage={() => {}} costsValid onSelect={() => {}} busy={false} feedback={null}
    roundTrip={10} startBlocked={stale} />);
  return parseHTML(html).document;
}

test("native ANDREA10 controls expose DEMO/OFF but no internal simulation action", () => {
  const doc = controls();
  assert.ok(doc.querySelector('[data-testid="button-a10-mode-demo"]'));
  assert.ok(doc.querySelector('[data-testid="button-a10-mode-off"]'));
  assert.equal(doc.querySelector('[data-testid="button-a10-mode-simulation"]'), null);
});

test("failed refresh or absent DEMO authorization blocks starting", () => {
  assert.equal(controls(true).querySelector('[data-testid="button-a10-mode-demo"]')?.hasAttribute("disabled"), true);
  assert.equal(controls(false, false).querySelector('[data-testid="button-a10-mode-demo"]')?.hasAttribute("disabled"), true);
});
