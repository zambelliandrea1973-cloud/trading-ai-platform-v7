import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BertoOrderReason, bertoOutcomeKey, bertoOutcomeTone, isBertoReadRecovering } from "./berto-outcome.tsx";
import { I18nProvider } from "../lib/i18n.tsx";

globalThis.React = React;

test("risk blocks stay amber, broker refusals are distinct, uncertainty stays negative", () => {
  const risk = { id: "7669", status: "REJECTED", outcomeKind: "RISK_BLOCK", error: "BERTO native spread/chase limit exceeded." };
  assert.equal(bertoOutcomeKey(risk), "outcome.RISK_BLOCK");
  assert.equal(bertoOutcomeTone(risk), "amber");
  assert.equal(bertoOutcomeKey({ status: "REJECTED" }), "outcome.BROKER_REJECTION");
  assert.equal(bertoOutcomeTone({ status: "UNCERTAIN" }), "negative");
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { localStorage: { getItem: () => "it", setItem() {} } };
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(BertoOrderReason, { order: risk })));
    assert.match(html, /Ordine bloccato dal filtro di rischio/);
    assert.doesNotMatch(html, /text-destructive|role="alert"/);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("both expired read responses and timeouts show recovery, real faults do not", () => {
  for (const failureKind of ["READ_TIMEOUT", "READ_INTERRUPTION"]) {
    assert.equal(isBertoReadRecovering({ failureKind, error: "Disconnected" }), true);
    assert.equal(isBertoReadRecovering({ failureKind, error: null }), false);
  }
  assert.equal(isBertoReadRecovering({ failureKind: "OTHER", error: "Invalid protocol" }), false);
});
