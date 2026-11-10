import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BertoOrderReason, bertoOutcomeKey, bertoOutcomeTone, isBertoReadRecovering, bertoNeedsIntervention, bertoRequestNeedsIntervention } from "./berto-outcome.tsx";
import { I18nProvider } from "../lib/i18n.tsx";

globalThis.React = React;

test("historical attempts stay amber and show their request time, not a later record update", () => {
  const risk = { id: "7669", status: "REJECTED", outcomeKind: "RISK_BLOCK", error: "BERTO native spread/chase limit exceeded.",
    createdAt: "2026-10-28T18:43:12.692Z", updatedAt: "2026-11-09T20:54:57.454Z" };
  assert.equal(bertoOutcomeKey(risk), "outcome.RISK_BLOCK");
  assert.equal(bertoOutcomeTone(risk), "amber");
  assert.equal(bertoOutcomeKey({ status: "REJECTED" }), "outcome.BROKER_REJECTION");
  assert.equal(bertoOutcomeTone({ status: "UNCERTAIN" }), "amber");
  assert.equal(bertoOutcomeTone({ status: "REJECTED", outcomeKind: "TECHNICAL_ERROR",
    error: "BERTO intent expired before broker execution." }), "amber");
  assert.equal(bertoOutcomeTone({ status: "REJECTED", outcomeKind: "PRECONDITION_BLOCK",
    error: "Terminal/account automated trading permission is disabled." }), "amber");
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { localStorage: { getItem: () => "it", setItem() {} } };
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(BertoOrderReason, { order: risk })));
    assert.match(html, /Ordine bloccato dal filtro di rischio/);
    assert.match(html, /Richiesta del/);
    assert.match(html, /28\/10\/2026/);
    assert.match(html, /19:43:12/);
    assert.match(html, /dateTime="2026-10-28T18:43:12.692Z"/);
    assert.doesNotMatch(html, /09\/11\/2026/);
    assert.doesNotMatch(html, /text-destructive|role="alert"/);
    const permission = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(BertoOrderReason, { order: { ...risk, outcomeKind: "PRECONDITION_BLOCK",
        error: "Terminal/account automated trading permission is disabled." } })));
    assert.match(permission, /Trading automatico non autorizzato al momento della richiesta/);
    assert.doesNotMatch(permission, /Intervento richiesto|text-destructive/);
    const missing = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(BertoOrderReason, { order: { ...risk, createdAt: "invalid" } })));
    assert.match(missing, /Data non disponibile/);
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
  assert.equal(isBertoReadRecovering({ failureKind: "OTHER", error: "Temporary check failure" }), true);
  assert.equal(isBertoReadRecovering({ failureKind: "OTHER", error: "Invalid protocol", healthDiagnostic: "PROTOCOL_INVALID" }), false);
});

test("red requires identified intervention, not just a technical failure", () => {
  for (const healthDiagnostic of ["CLOCK_SKEW", "PROTOCOL_INVALID"]) {
    assert.equal(bertoNeedsIntervention({ error: "Check failed", healthDiagnostic }), true);
  }
  for (const healthDiagnostic of ["READ_TIMEOUT", "HEARTBEAT_STALE", "HEALTH_UNAVAILABLE", null]) {
    assert.equal(bertoNeedsIntervention({ error: "Check failed", healthDiagnostic }), false);
  }
  assert.equal(bertoNeedsIntervention({ error: null, healthDiagnostic: "CLOCK_SKEW" }), false);
  assert.equal(bertoRequestNeedsIntervention({ status: 503 }), false);
  assert.equal(bertoRequestNeedsIntervention({ status: 403 }), true);
});
