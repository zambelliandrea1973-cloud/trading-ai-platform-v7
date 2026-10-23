import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BertoReviewFeedback, reviewFeedback } from "./berto-review-feedback.tsx";

globalThis.React = React;
const missingPlan = "Nessun piano di sessione registrato: attendere dati e piano validi.";

test("pre-opening and first-candle waits are informational, not missing-data errors", () => {
  assert.deepEqual(reviewFeedback("WAIT_SESSION", missingPlan), {
    waitKey: "bsr.waitSession", error: undefined,
  });
  assert.deepEqual(reviewFeedback("WAIT_FIRST_CANDLE", missingPlan), {
    waitKey: "bsr.waitFirstCandle", error: undefined,
  });
  assert.deepEqual(reviewFeedback("WAIT_FIRST_CANDLE",
    "La prima candela M1 della sessione non è ancora chiusa."), {
    waitKey: "bsr.waitFirstCandle", error: undefined,
  });
});

test("after opening, missing plans and genuine errors remain errors", () => {
  for (const phase of ["WAIT_DATA", "WAIT_QUOTE", "MONITORING", "PAUSED", undefined]) {
    assert.deepEqual(reviewFeedback(phase, missingPlan), {
      waitKey: undefined, error: missingPlan,
    });
  }
  const error = "Risposta del bridge in uscita scaduta.";
  assert.equal(reviewFeedback("WAIT_SESSION", error).error, error);
  assert.deepEqual(reviewFeedback("WAIT_SESSION", error, true), {
    waitKey: undefined, error,
  });
});

test("waiting feedback is amber and accessible; real errors retain the alert", () => {
  const waiting = renderToStaticMarkup(React.createElement(BertoReviewFeedback, {
    waiting: "La sessione USA di oggi non è ancora aperta.",
  }));
  assert.match(waiting, /role="status"/);
  assert.match(waiting, /amber-500/);
  assert.doesNotMatch(waiting, /role="alert"|destructive/);
  const failed = renderToStaticMarkup(React.createElement(BertoReviewFeedback, {
    error: "Dati mancanti dopo l’apertura.",
  }));
  assert.match(failed, /role="alert"/);
  assert.match(failed, /text-destructive/);
});
