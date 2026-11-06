import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../lib/i18n.tsx";
import { Mt5HealthDiagnostic, mt5HealthDiagnosticKey } from "./mt5-health-diagnostic.tsx";

globalThis.React = React;

test("health diagnostics show distinct localized summaries with explanations initially hidden", () => {
  const originalWindow = globalThis.window;
  try {
    for (const [locale, expected] of [
      ["it", ["Controllo MT5 scaduto", "Heartbeat MT5 nel futuro", "Prova MT5 non recente", "Risposta MT5 non valida", "Controllo MT5 non disponibile"]],
      ["en", ["MT5 health check timed out", "MT5 heartbeat is in the future", "MT5 proof is stale", "Invalid MT5 response", "MT5 health check unavailable"]],
    ]) {
      globalThis.window = { localStorage: { getItem: () => locale } };
      const codes = ["READ_TIMEOUT", "CLOCK_SKEW", "HEARTBEAT_STALE", "PROTOCOL_INVALID", "HEALTH_UNAVAILABLE"];
      for (const [index, code] of codes.entries()) {
        const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
          React.createElement(Mt5HealthDiagnostic, { code })));
        assert.ok(html.includes(expected[index]), `${locale}: ${code}`);
        assert.match(html, /button-info-mt5-health/);
        assert.match(html, /aria-expanded="false"/);
        assert.ok(!html.includes("LIVE"), "extended explanation is not visible until Info opens");
        assert.ok(!html.includes(`bde.health.${code}`), "must render translated text, not keys");
      }
    }
  } finally { globalThis.window = originalWindow; }
});

test("unknown diagnostics cannot become user-visible bridge text or translation keys", () => {
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => "en" } };
  try {
    for (const code of [null, undefined, "__proto__", "constructor", "account=private token=private"]) {
      assert.equal(mt5HealthDiagnosticKey(code), null);
      assert.equal(renderToStaticMarkup(React.createElement(I18nProvider, null,
        React.createElement(Mt5HealthDiagnostic, { code }))), "");
    }
  } finally { globalThis.window = originalWindow; }
});
