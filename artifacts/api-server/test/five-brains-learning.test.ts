import assert from "node:assert/strict";
import test from "node:test";
import { advanceFiveBrainsLearning, fiveBrainsCandidates, learnedFiveBrainsSignal,
  recordFiveBrainsOutcome } from "../src/lib/fiveBrains-learning";
import { advanceFiveBrainsPaper, initialFiveBrainsPaperBook } from "../src/lib/fiveBrains-paper-engine";
import { paperDailyLoss } from "../src/lib/fiveBrains-paper-risk";
import { evaluateMasterDecision, type MasterDecisionInput } from "../src/lib/masterDecisionEngine";
import { newLearningState, type RuleOutcome } from "../src/lib/adaptive-paper-learning";
import { fiveBrainsPaperReadiness } from "../src/lib/fiveBrains-paper-readiness";
import type { FeedSnapshot } from "../src/lib/fiveBrainsFeeds";

test("owner-approved PAPER bootstrap ignores missing news honestly, then incorporates it automatically", () => {
  const input: MasterDecisionInput = { horizon: "intraday", technical: { score: 90, confidence: 90 },
    macroNews: { score: 0, confidence: 90 },
    safety: { brokerConnected: true, dataHealth: "OK", unavailableRiskControls: 2 } };
  const evidence = Object.fromEntries(["technical", "macroCalendar", "news", "fundamentals", "statistical", "account"]
    .map(name => [name, { health: name === "news" ? "UNAVAILABLE" : "OK" }])) as MasterDecisionInput["feedEvidence"];
  const feeds = { market: { bid: 100, ask: 101 }, evidence } as FeedSnapshot;
  assert.deepEqual(fiveBrainsPaperReadiness(feeds), {
    ready: true, newsPending: true, macroCalendarPending: false, macroNewsPending: true,
    fundamentalPending: false, optionalFeedsPending: true, excludedBrains: ["macroNews"],
  });
  const pending = { ...input, macroNews: { score: 0, confidence: 100 }, feedEvidence: evidence };
  const strict = fiveBrainsCandidates(pending);
  assert.ok(Object.values(strict).every(p => p.hardVeto));
  const bootstrap = fiveBrainsCandidates(pending, [], new Date().toISOString(), true).responsive;
  assert.equal(bootstrap.decision, "BUY");
  assert.equal(bootstrap.brainScores.macroNews, null, "Missing news cannot inject a fake score");
  assert.equal(bootstrap.weightsUsed.macroNews, undefined);
  assert.ok(bootstrap.sizeMultiplier > 0 && bootstrap.sizeMultiplier <= .25);
  assert.ok(bootstrap.softGuards.some(s => s.includes("senza notizie")));
  const joined = fiveBrainsCandidates({ ...pending,
    feedEvidence: { ...evidence!, news: { health: "OK" } } as MasterDecisionInput["feedEvidence"],
  }, [], new Date().toISOString(), true).responsive;
  assert.equal(joined.brainScores.macroNews, 0);
  assert.ok(joined.weightsUsed.macroNews > 0);
  assert.ok(joined.finalScore! < bootstrap.finalScore!, "New adverse news must affect the decision");
  for (const name of ["technical", "macroCalendar", "fundamentals", "statistical", "account"] as const) {
    const bad = { ...pending, feedEvidence: { ...evidence!, [name]: { health: "UNAVAILABLE" } } } as MasterDecisionInput;
    assert.equal(fiveBrainsCandidates(bad, [], new Date().toISOString(), true).responsive.hardVeto, true);
    const readiness = fiveBrainsPaperReadiness({ ...feeds, evidence: bad.feedEvidence } as FeedSnapshot);
    assert.equal(readiness.ready, name === "macroCalendar" || name === "fundamentals");
    if (name === "macroCalendar") assert.ok(readiness.excludedBrains.includes("macroNews"));
    if (name === "fundamentals") assert.ok(readiness.excludedBrains.includes("fundamental"));
  }
});

test("PAPER excludes unavailable macro and fundamentals, halves size, and restores them when verified", () => {
  const at = new Date().toISOString();
  const unavailable = Object.fromEntries(["technical", "macroCalendar", "news", "fundamentals", "statistical", "account"]
    .map(name => [name, { health: name === "macroCalendar" || name === "fundamentals" ? "DEGRADED" : "OK" }]))
    as MasterDecisionInput["feedEvidence"];
  const candidateInput = { ...input, feedEvidence: unavailable };
  const feeds = { market: { symbol: "US500", bid: 100, ask: 100.2 }, evidence: unavailable } as FeedSnapshot;
  const permission = fiveBrainsPaperReadiness(feeds);
  assert.equal(permission.ready, true);
  assert.deepEqual(permission.excludedBrains, ["macroNews", "fundamental"]);
  assert.equal(permission.macroCalendarPending, true);
  assert.equal(permission.fundamentalPending, true);

  const strict = fiveBrainsCandidates(candidateInput, [], at, true).responsive;
  assert.equal(strict.hardVeto, true, "The optional exclusions must be explicit, not global");
  const experimental = fiveBrainsCandidates(candidateInput, [], at, true, "US500", {
    allowMissingMacroCalendar: permission.macroCalendarPending,
    allowMissingFundamental: permission.fundamentalPending,
  }).responsive;
  assert.equal(experimental.hardVeto, false);
  assert.equal(experimental.brainScores.macroNews, null);
  assert.equal(experimental.brainScores.fundamental, null);
  assert.deepEqual(Object.keys(experimental.weightsUsed).sort(), ["statistical", "technical"]);
  assert.ok(experimental.sizeMultiplier > 0 && experimental.sizeMultiplier <= .25);
  assert.ok(experimental.softGuards.some(guard => /size dimezzata/.test(guard)));

  const recoveredEvidence = Object.fromEntries(Object.keys(unavailable!).map(name =>
    [name, { health: "OK" }])) as MasterDecisionInput["feedEvidence"];
  const recovered = fiveBrainsPaperReadiness({ ...feeds, evidence: recoveredEvidence } as FeedSnapshot);
  assert.deepEqual(recovered.excludedBrains, []);
  const joined = fiveBrainsCandidates({ ...candidateInput, feedEvidence: recoveredEvidence }, [], at, true,
    "US500", { allowMissingMacroCalendar: true, allowMissingFundamental: true }).responsive;
  assert.equal(joined.brainScores.macroNews, input.macroNews.score);
  assert.ok(joined.brainScores.fundamental !== null);
});

const input: MasterDecisionInput = {
  horizon: "intraday", technical: { score: 85, confidence: 90 }, macroNews: { score: 80, confidence: 80 },
  fundamentals: { price: 100, epsTtm: 5, epsForward: 6, expectedEpsGrowthPct: 20,
    revenueGrowthPct: 15, operatingMarginPct: 25, roePct: 22, debtToEquity: .5, sectorPeMedian: 25 },
  statistical: { correlation: .8, historicalCorrelation: .75, zScore: 1.8,
    cointegrationPValue: .03, leadLagStrength: 76, breadthConfirmation: 82,
    volatilityRatio: 1.1, directionalBias: "BULLISH" },
  safety: { brokerConnected: true, dataHealth: "OK", unavailableRiskControls: 2 },
};
function market(now: number, bid = 100, ask = 100.2) {
  const last = Math.floor((now - 360000) / 300000) * 300;
  return { observedAt: new Date(now).toISOString(), quoteAt: new Date(now).toISOString(), bid, ask,
    pointValuePerLot: 1, minimumLot: .01, maximumLot: 100, lotStep: .01, m1: [],
    m5: Array.from({ length: 16 }, (_, i) => ({ time: last - (15 - i) * 300,
      open: 100, high: 101, low: 99, close: 100 })) };
}
function evidence(now: number, r: number, symbol = "US500"): RuleOutcome[] {
  return Array.from({ length: 5 }, (_, i) => ({ id: `source-${i}`, rule: `BERTO_${i}`, symbol,
    side: "buy", openedAt: new Date(now - 7200000).toISOString(),
    closedAt: new Date(now - 3600000).toISOString(), r, kind: "RECORDED_PAPER" }));
}

test("Five Brains starts PAPER exploration immediately, with all four score brains and safety cap", () => {
  const now = Date.now(), at = new Date(now).toISOString(), candidates = fiveBrainsCandidates(input);
  const learning = advanceFiveBrainsLearning({ market: market(now), at, source: [], candidates, ready: true });
  assert.equal(learning.selection.phase, "EXPLORING");
  assert.equal(learning.selection.profile, "responsive");
  assert.equal(learning.selection.riskMultiplier, .5);
  for (const p of Object.values(candidates)) {
    assert.deepEqual(Object.keys(p.weightsUsed).sort(), ["fundamental", "macroNews", "statistical", "technical"]);
    assert.ok(p.sizeMultiplier <= .5, "Unavailable controls retain their half-size cap");
  }
  const signal = learnedFiveBrainsSignal({ ready: true }, learning, candidates);
  assert.equal(signal.decision, "BUY");
  assert.ok(signal.sizeMultiplier! > 0 && signal.sizeMultiplier! <= .25);
  const opened = advanceFiveBrainsPaper({ book: initialFiveBrainsPaperBook(), market: market(now), signal, cycleAt: at });
  assert.equal(opened.phase, "POSITION_OPEN");
  assert.equal(opened.book.position?.learningProfile, "responsive");
  assert.ok(opened.book.position!.riskAmount <= 5000 * .02 * signal.sizeMultiplier!);
  const again = advanceFiveBrainsLearning({ previous: learning, market: market(now + 10),
    at: new Date(now + 10).toISOString(), candidates, ready: true });
  assert.equal(again.selection.profile, learning.selection.profile, "Polling must not rotate the experiment");
});

test("BERTO wins and losses affect bounded risk and same-side thresholds, never foreign or future evidence", () => {
  const now = Date.now(), at = new Date(now).toISOString(), candidates = fiveBrainsCandidates(input);
  const up = advanceFiveBrainsLearning({ market: market(now), at, candidates, source: evidence(now, 1), ready: true });
  const down = advanceFiveBrainsLearning({ market: market(now), at, candidates, source: evidence(now, -1), ready: true });
  assert.ok(up.selection.riskMultiplier > .5);
  assert.ok(down.selection.riskMultiplier < .5);
  assert.ok(up.selection.riskMultiplier <= 1 && down.selection.riskMultiplier >= .25);
  const borderline: MasterDecisionInput = { ...input, technical: { score: 62, confidence: 90 },
    macroNews: { score: 62, confidence: 90 }, fundamentals: undefined, statistical: undefined,
    safety: { brokerConnected: true, dataHealth: "OK" } };
  assert.equal(fiveBrainsCandidates(borderline, evidence(now, 2), at).responsive.decision, "BUY");
  assert.equal(fiveBrainsCandidates(borderline, evidence(now, -2), at).responsive.decision, "WAIT");
  assert.deepEqual(fiveBrainsCandidates(input, evidence(now, 3, "NASDAQ"), at), fiveBrainsCandidates(input, [], at));
  const noNasdaqEvidence = fiveBrainsCandidates(input, [], at, true, "NASDAQ");
  assert.deepEqual(fiveBrainsCandidates(input, evidence(now, 3, "US500"), at, true, "NASDAQ"), noNasdaqEvidence,
    "US500 outcomes must not tune the NASDAQ entry");
  const nasdaqEvidence = evidence(now, 3, "NASDAQ");
  const nasdaqLearning = advanceFiveBrainsLearning({ market: { ...market(now), symbol: "NASDAQ" }, at,
    source: [...evidence(now, 3, "US500"), ...nasdaqEvidence], candidates, ready: true });
  assert.deepEqual(nasdaqLearning.source, nasdaqEvidence, "NASDAQ learning stores only its own market's outcomes");
  const future = evidence(now, 3).map(o => ({ ...o, closedAt: new Date(now + 10000).toISOString() }));
  assert.deepEqual(fiveBrainsCandidates(input, future, at), fiveBrainsCandidates(input, [], at));
  assert.equal(up.selection.phase, "EXPLORING", "Early profits are not certification");
});

test("Five Brains requires 15 closed outcomes per rule before source adoption", () => {
  const now = Date.now(), at = new Date(now).toISOString();
  const daily = (rule: string, r: number, count: number): RuleOutcome[] =>
    Array.from({ length: count }, (_, i) => {
      const opened = now - (count - i) * 86400000 - 2 * 3600000;
      return { id: `${rule}-${i}`, rule, symbol: "US500", side: "buy",
        openedAt: new Date(opened).toISOString(), closedAt: new Date(opened + 3600000).toISOString(),
        r, kind: "RECORDED_PAPER" };
    });
  const previous = () => ({
    version: 1 as const,
    selection: { ...newLearningState(new Date(now - 40 * 86400000).toISOString()),
      outcomes: [...daily("baseline", .2, 15), ...daily("responsive", 1, 15)] },
    trials: {},
  });

  const adopted = advanceFiveBrainsLearning({ previous: previous(), market: market(now), at,
    source: daily("BERTO_VARIANT_2", .8, 15), ready: false });
  assert.equal(adopted.selection.phase, "VALIDATED");
  assert.equal(adopted.selection.profile, "responsive");

  const notYetAdopted = advanceFiveBrainsLearning({ previous: previous(), market: market(now), at,
    source: daily("BERTO_VARIANT_2", .8, 14), ready: false });
  assert.notEqual(notYetAdopted.selection.phase, "VALIDATED");
});

test("Five Brains rechecks after 15 new BERTO and own PAPER closes, not counterfactuals", () => {
  const now = Date.now(), at = new Date(now).toISOString();
  const daily = (rule: string, r: number, count: number, latestDaysAgo: number): RuleOutcome[] =>
    Array.from({ length: count }, (_, i) => {
      const daysAgo = latestDaysAgo + count - 1 - i;
      const closed = now - daysAgo * 86400000;
      const opened = closed - 3600000;
      return { id: `${rule}-${latestDaysAgo}-${i}`, rule, symbol: "US500", side: "buy",
        openedAt: new Date(opened).toISOString(), closedAt: new Date(closed).toISOString(),
        r, kind: "RECORDED_PAPER" };
    });
  const previous = {
    version: 1 as const,
    selection: { ...newLearningState(new Date(now - 60 * 86400000).toISOString()),
      outcomes: [...daily("baseline", .2, 15, 16), ...daily("responsive", 1, 15, 16)] },
    trials: {},
  };
  const initialSource = daily("BERTO_VARIANT_2", .8, 15, 31);
  const adopted = advanceFiveBrainsLearning({ previous, market: market(now), at,
    source: initialSource, ready: false });
  assert.equal(adopted.selection.phase, "VALIDATED");
  const firstReviewAt = adopted.selection.lastBatchReviewAt;

  const nextSource = daily("BERTO_VARIANT_2", -1, 14, 2);
  const waiting = advanceFiveBrainsLearning({ previous: adopted, market: market(now), at,
    source: [...initialSource, ...nextSource], ready: false });
  assert.equal(waiting.selection.lastBatchReviewAt, firstReviewAt);
  assert.equal(waiting.selection.phase, "VALIDATED");

  waiting.selection.outcomes.push({ id: "own-paper-close", rule: "responsive", symbol: "US500",
    side: "buy", openedAt: new Date(now - 2 * 3600000).toISOString(),
    closedAt: new Date(now - 3600000).toISOString(), r: -.5, kind: "RECORDED_PAPER" });
  const reviewed = advanceFiveBrainsLearning({ previous: waiting, market: market(now), at,
    source: [...initialSource, ...nextSource], ready: false });
  assert.equal(reviewed.selection.lastBatchReviewAt, new Date(now - 3600000).toISOString());
});

test("many positive outcomes from a consistently winning bot outweigh a thin losing source", () => {
  const now = Date.now(), at = new Date(now).toISOString();
  const borderline: MasterDecisionInput = { ...input, technical: { score: 62, confidence: 90 },
    macroNews: { score: 62, confidence: 90 }, fundamentals: undefined, statistical: undefined,
    safety: { brokerConnected: true, dataHealth: "OK" } };
  const one = evidence(now, -1)[0]!;
  const winningBerto10 = Array.from({ length: 40 }, (_, i) => ({
    ...one, id: `berto10-${i}`, rule: "BERTO_VARIANT_10:RESPINTA", r: 0.4,
    openedAt: new Date(now - 90 * 60_000 - i * 60_000).toISOString(),
    closedAt: new Date(now - 60 * 60_000 - i * 60_000).toISOString(),
  }));
  const thinLoss = [{ ...one, id: "berto2-loss", rule: "BERTO_VARIANT_2", r: -1 }];
  const losingOnly = fiveBrainsCandidates(borderline, thinLoss, at).responsive;
  const combined = fiveBrainsCandidates(borderline, [...winningBerto10, ...thinLoss], at).responsive;
  assert.equal(losingOnly.decision, "WAIT");
  assert.equal(combined.decision, "BUY",
    "sample strength and positive per-bot results should outweigh a thin losing source");
});

test("BERTO11 v1.24 Respinta and Rottura outcomes train US500, never the NASDAQ brain", () => {
  const now = Date.now(), at = new Date(now).toISOString();
  const borderline: MasterDecisionInput = { ...input, technical: { score: 62, confidence: 90 },
    macroNews: { score: 62, confidence: 90 }, fundamentals: undefined, statistical: undefined,
    safety: { brokerConnected: true, dataHealth: "OK" } };
  const base = evidence(now, .4)[0]!;
  const berto11 = Array.from({ length: 40 }, (_, i) => ({
    ...base, id: `berto11-${i}`, rule: `BERTO_VARIANT_11:${i % 2 ? "RESPINTA" : "ROTTURA15"}`,
    symbol: "US500", r: .4,
    openedAt: new Date(now - 90 * 60_000 - i * 60_000).toISOString(),
    closedAt: new Date(now - 60 * 60_000 - i * 60_000).toISOString(),
  }));
  const us500 = fiveBrainsCandidates(borderline, berto11, at, true, "US500").responsive;
  const nasdaq = fiveBrainsCandidates(borderline, berto11, at, true, "NASDAQ").responsive;
  assert.equal(us500.decision, "BUY");
  assert.deepEqual(nasdaq, fiveBrainsCandidates(borderline, [], at, true, "NASDAQ").responsive);
});

test("safety/news/feed vetoes and stale signals cannot be overridden by any learned profile", () => {
  const now = Date.now(), at = new Date(now).toISOString();
  const veto = fiveBrainsCandidates({ ...input, safety: { ...input.safety, dailyLossPct: 4 } });
  for (const p of Object.values(veto)) {
    assert.equal(p.hardVeto, true); assert.equal(p.sizeMultiplier, 0);
  }
  const missing = fiveBrainsCandidates({ ...input,
    feedEvidence: { news: { health: "UNAVAILABLE" } } as MasterDecisionInput["feedEvidence"] });
  assert.ok(Object.values(missing).every(p => p.decision === "NO_TRADE"));
  const learning = advanceFiveBrainsLearning({ at, market: market(now), source: [], candidates: veto, ready: true });
  assert.equal(learnedFiveBrainsSignal({ ready: false }, learning, veto).ready, false);
  assert.ok(Object.values(learning.trials).every(b => b?.position === null));
  assert.deepEqual(evaluateMasterDecision(input), evaluateMasterDecision(input, { mode: "PAPER", profile: "baseline" }));
});

test("recorded PAPER losses replace matching counterfactual, survive reload and drive subsequent learning", () => {
  const now = Date.now(), at = new Date(now).toISOString(), candidates = fiveBrainsCandidates(input);
  const learning = advanceFiveBrainsLearning({ market: market(now), at, source: [], candidates, ready: true });
  const profile = learning.selection.profile;
  const trade = { openedAt: new Date(now - 2000).toISOString(), closedAt: new Date(now - 1000).toISOString(),
    side: "buy" as const, netProfit: -50, riskAmount: 50 };
  const id = `five:${profile}:${trade.openedAt}`;
  learning.selection.outcomes.push({ id, rule: profile, symbol: "US500", side: "buy",
    openedAt: trade.openedAt, closedAt: trade.closedAt, r: 1, kind: "COUNTERFACTUAL" });
  recordFiveBrainsOutcome(learning, trade, profile);
  recordFiveBrainsOutcome(learning, trade, profile);
  assert.equal(learning.selection.outcomes.filter(o => o.id === id).length, 1);
  assert.equal(learning.selection.outcomes.find(o => o.id === id)?.kind, "RECORDED_PAPER");
  const next = advanceFiveBrainsLearning({ previous: JSON.parse(JSON.stringify(learning)),
    market: market(now + 10), at: new Date(now + 10).toISOString(), candidates, ready: true });
  assert.equal(next.selection.outcomes.find(o => o.id === id)?.r, -1);
  assert.ok(next.selection.exploration?.scores.find(s => s.profile === profile)!.meanR! < 0);
});

test("PAPER daily loss requires fresh complete own evidence and includes open loss without DEMO P&L", () => {
  const now = Date.now(), at = new Date(now).toISOString();
  const risk = { observedAt: at, lastCycleAt: at, historyValid: true, balance: 4800, equity: 4750,
    closedTrades: [{ closedAt: at, netProfit: -200 }] };
  assert.equal(paperDailyLoss(risk, now), 5);
  assert.equal(paperDailyLoss({ ...risk, historyValid: false }, now), null);
  assert.equal(paperDailyLoss({ ...risk, lastCycleAt: new Date(now - 61000).toISOString() }, now), null);
  assert.equal(paperDailyLoss({ ...risk, balance: 5000, equity: 5000, closedTrades: [] }, now), 0);
});
