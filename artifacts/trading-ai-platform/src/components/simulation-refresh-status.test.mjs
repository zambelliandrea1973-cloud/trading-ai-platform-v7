import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { parseHTML } from "linkedom";
import { SimulationRefreshStatus } from "./simulation-refresh-status.tsx";

const { window } = parseHTML("<html><body></body></html>");
// The workspace preserves JSX for Vite; tsx's standalone transform uses React.createElement.
globalThis.React = React;
globalThis.window = window;
globalThis.document = window.document;
const { createRoot } = await import("react-dom/client");
const { flushSync } = await import("react-dom");

// Simulate a translator replacing React-owned text with nested <font> elements.
function translateTextNodes(node) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 3 && child.textContent) {
      const font = document.createElement("font");
      font.textContent = child.textContent;
      node.replaceChild(font, child);
    } else {
      translateTextNodes(child);
    }
  }
}

function fixture() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const errors = [];
  const root = createRoot(container, { onUncaughtError: (error) => errors.push(error) });
  return { container, errors, root };
}

test("reproduces the old mixed-text failure after external DOM translation", () => {
  const { container, errors, root } = fixture();
  const legacy = (fetching) => React.createElement("p", null,
    React.createElement("span", null, "Ultimo aggiornamento: ",
      React.createElement("span", null, "16:30:00"),
      fetching ? " · Aggiornamento" : ""));
  flushSync(() => root.render(legacy(true)));
  translateTextNodes(container);
  flushSync(() => root.render(legacy(false)));
  assert.ok(errors.some((error) => /not a child|removeChild/i.test(error.message)),
    "the regression fixture must actually reproduce the lost-child error");
  flushSync(() => root.unmount());
  container.remove();
});

test("refresh status survives translated text across repeated polling updates", () => {
  const { container, errors, root } = fixture();
  const render = (extra) => flushSync(() => root.render(React.createElement(
    SimulationRefreshStatus,
    { label: "Ultimo aggiornamento", updatedAt: "16:30:00", note: "Dati Axi", ...extra },
  )));
  render({ refreshing: "Aggiornamento" });
  assert.deepEqual(errors, []);
  translateTextNodes(container);
  render({ updatedAt: "16:30:10" });
  assert.match(container.textContent, /16:30:10/);
  assert.doesNotMatch(container.textContent, /Aggiornamento/);
  render({ refreshing: "Aggiornamento", error: "Errore aggiornamento" });
  translateTextNodes(container);
  render({ updatedAt: "16:30:20" });
  assert.match(container.textContent, /16:30:20/);
  assert.doesNotMatch(container.textContent, /Errore aggiornamento|Aggiornamento/);
  assert.equal(container.querySelector("[translate=no]")?.getAttribute("translate"), "no");
  assert.deepEqual(errors, []);
  flushSync(() => root.unmount());
  container.remove();
});
