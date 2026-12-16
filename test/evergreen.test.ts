import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyVerdict,
  attachOutcomes,
  budgetFor,
  contentChanged,
  dateTheFraming,
  dynamicCeiling,
  effectiveCaps,
  escalation,
  freshnessState,
  guardDelta,
  needsReview,
  nextLookAt,
  presentTenseViolation,
  probeAllowed,
  probeQueries,
  remaining,
  renderHeader,
  renderReviewCard,
  roundFits,
  stage0,
  tbsFor,
  validateOutcomes,
  type Conclusion,
  type LabelledItem,
} from "../src/index.ts";
import { DAY, NOW } from "./fixtures.ts";

const fresh = { importance: 4, decisionLinked: false, now: NOW };

test("freshness by volatility", () => {
  assert.equal(freshnessState({ ...fresh, volatility: "fast", lastLookAt: NOW - 10 * DAY }), "fresh");
  assert.equal(freshnessState({ ...fresh, volatility: "fast", lastLookAt: NOW - 20 * DAY }), "ageing");
  assert.equal(freshnessState({ ...fresh, volatility: "fast", lastLookAt: NOW - 50 * DAY }), "stale");
  assert.equal(freshnessState({ ...fresh, volatility: "live", lastLookAt: NOW - 2 * DAY }), "stale");
  assert.equal(freshnessState({ ...fresh, volatility: "fixed", lastLookAt: 0 }), "fresh");
  assert.equal(nextLookAt("medium", NOW), NOW + 90 * DAY);
});

test("low-importance conclusions nobody touches go dormant; important or decision-linked ones never do", () => {
  const old = { volatility: "slow" as const, lastLookAt: NOW - 200 * DAY, now: NOW };
  assert.equal(freshnessState({ ...old, importance: 2, decisionLinked: false }), "dormant");
  assert.equal(freshnessState({ ...old, importance: 2, decisionLinked: false, lastEngagementAt: NOW - 5 * DAY }), "fresh");
  assert.equal(freshnessState({ ...old, importance: 5, decisionLinked: false }), "fresh");
  assert.equal(freshnessState({ ...old, importance: 2, decisionLinked: true }), "fresh");
});

test("the header is code-rendered and the present tense is banned for an old conclusion", () => {
  const h = renderHeader({ ...fresh, volatility: "fast", lastLookAt: NOW - 20 * DAY, formedAt: Date.UTC(2026, 2, 3), confidence: "likely", scope: "delta" });
  assert.equal(h, "In March 2026 I concluded this (likely); I last looked on 12 May 2026, against newer sources. It is getting old.");
  assert.equal(presentTenseViolation("Fares are currently frozen.", "ageing"), "currently");
  assert.equal(presentTenseViolation("Fares are currently frozen.", "fresh"), null);
  assert.equal(dateTheFraming("Fares are currently frozen.", Date.UTC(2026, 2, 3)), "Fares are as of March 2026 frozen.");
});

test("delta windows map to time-bounded search", () => {
  assert.equal(tbsFor(NOW - DAY / 2, NOW), "qdr:d");
  assert.equal(tbsFor(NOW - 5 * DAY, NOW), "qdr:w");
  assert.equal(tbsFor(NOW - 20 * DAY, NOW), "qdr:m");
  assert.equal(tbsFor(NOW - 90 * DAY, NOW), "qdr:y");
});

test("every prior finding needs an outcome, and a change needs a new citation", () => {
  const prior = [{ id: "f1", text: "a", cardIds: [] }, { id: "f2", text: "b", cardIds: [] }, { id: "f3", text: "c", cardIds: [] }];
  const r = validateOutcomes(prior, [{ priorId: "f1", outcome: "strengthened", cites: ["n1", "ghost"] }, { priorId: "f2", outcome: "weakened", cites: [] }], new Set(["n1"]));
  assert.deepEqual(r.outcomes, [{ priorId: "f1", outcome: "strengthened", cites: ["n1"] }]);
  assert.deepEqual(r.invalid, ["f2"]);
  assert.deepEqual(r.missing, ["f3"]);
  const attached = attachOutcomes([{ cardIds: ["n9"] }, { cardIds: ["n1"] }], r.outcomes);
  assert.deepEqual(attached.map((f) => f.priorId), [null, "f1"]);
});

test("one lineage can never revise or reverse a conclusion", () => {
  assert.deepEqual(guardDelta({ delta: "reversed", independentRoots: 1 }), { delta: "weakened", guarded: true });
  assert.deepEqual(guardDelta({ delta: "reversed", independentRoots: 2 }), { delta: "reversed", guarded: false });
  assert.deepEqual(guardDelta({ delta: "revised", independentRoots: 1, firstPartyPrimary: true }), { delta: "revised", guarded: false });
  assert.equal(needsReview({ importance: 3, decisionLinked: true }, "revised"), true);
  assert.equal(needsReview({ importance: 3, decisionLinked: false }, "revised"), false);
});

test("a delta pass suggests a full re-run, and says why", () => {
  const e = escalation({ now: NOW, judgments: [{ volatility: "fast", lastLookAt: NOW - 100 * DAY, decisionLinked: true, delta: "reversed", supporting: 4, changedOrInvalidated: 3 }] });
  assert.equal(e.suggestFullRerun, true);
  assert.deepEqual(e.reasons.sort(), ["decision_linked_reversed", "over_half_evidence_changed", "stale_beyond_twice_threshold"]);
  assert.equal(escalation({ now: NOW, judgments: [{ volatility: "slow", lastLookAt: NOW, decisionLinked: false, delta: null, supporting: 2, changedOrInvalidated: 1 }] }).suggestFullRerun, false);
  assert.equal(contentChanged("a", "b"), true);
  assert.equal(contentChanged(null, "b"), false);
});

const conclusion = (p: Partial<Conclusion> = {}): Conclusion => ({
  id: "k1", text: "Harbourline Transit ridership is recovering.", band: "medium_high", term: null, cruxes: ["weekday commuter ridership"], signposts: [{ id: "s1", text: "fare revenue report" }],
  importance: 3, decisionLinked: false, lastLookAt: NOW - 30 * DAY, items: [], ...p,
});
const item = (p: Partial<LabelledItem> = {}): LabelledItem => ({
  id: `i${Math.random()}`, title: "Weekday commuter ridership falls again", snippet: null, publisher: "example-news.test", observedAt: NOW - DAY, recordedAt: NOW, independence: "independent", lineageRoot: null, cited: false, label: "contradicts", ...p,
});

test("stage 0 passes only conclusions the new items touch; a request always passes", () => {
  const touched = conclusion({ items: [item()] });
  const untouched = conclusion({ id: "k2", items: [item({ title: "Weather this weekend" })] });
  assert.deepEqual(stage0([touched, untouched], "autonomous").map((k) => k.id), ["k1"]);
  assert.equal(stage0([touched, untouched], "request").length, 2);
});

test("verdicts are applied under guards", () => {
  const k = conclusion();
  const one = [item({ lineageRoot: "r1" })];
  const g = applyVerdict(k, { outcome: "reversed", text: "Ridership is falling.", band: "medium", reason: "x" }, one, "autonomous");
  assert.deepEqual([g.outcome, g.band, g.guarded], ["weakened", "medium", true]);
  const two = [item({ lineageRoot: "r1" }), item({ lineageRoot: "r2" })];
  assert.equal(applyVerdict(k, { outcome: "reversed", text: "Ridership is falling.", band: "medium", reason: "x" }, two, "autonomous").outcome, "reversed");
  assert.equal(applyVerdict(k, { outcome: "reversed", text: null, band: null, reason: "x" }, two, "autonomous").outcome, "needs_research");
  const pressure = applyVerdict(k, { outcome: "weakened", text: null, band: "low", reason: "user disagreed" }, [item({ label: "consistent" })], "request");
  assert.equal(pressure.outcome, "no_material_change");
  const up = applyVerdict(conclusion({ band: "low" }), { outcome: "strengthened", text: null, band: "high", reason: "x" }, two, "autonomous");
  assert.equal(up.band, "medium");
});

test("review card is chronological; probes are rate-limited and scrubbed", () => {
  const card = renderReviewCard(conclusion(), [item({ title: "Later", observedAt: NOW }), item({ title: "Earlier", observedAt: NOW - 5 * DAY })]);
  assert.ok(card.indexOf("Earlier") < card.indexOf("Later"));
  assert.equal(probeAllowed({ usedToday: 0, usedThisMonth: 3 }), true);
  assert.equal(probeAllowed({ usedToday: 1, usedThisMonth: 1 }), false);
  assert.deepEqual(probeQueries(conclusion()), ["weekday commuter ridership evidence", "fare revenue report weekday commuter ridership"]);
  assert.deepEqual(probeQueries(conclusion(), (q) => (q.includes("fare") ? null : q)), ["weekday commuter ridership evidence"]);
});

test("budgets: delta mode narrows, remaining never negative, the ceiling protects the tail", () => {
  const deep = budgetFor("deep");
  const eff = effectiveCaps(deep, "delta");
  assert.deepEqual(eff, budgetFor("update"));
  assert.equal(remaining(eff, { searches: 99 }).searches, 0);
  assert.equal(roundFits(remaining(eff, { micros: eff.micros })), false);
  assert.equal(dynamicCeiling({ remainingMicros: 100_000, tailReserveMicros: 40_000, inputMicros: 10_000, outputMicrosPerToken: 10, stepCeiling: 8_000 }), 5_000);
  assert.equal(dynamicCeiling({ remainingMicros: 30_000, tailReserveMicros: 40_000, inputMicros: 0, outputMicrosPerToken: 10, stepCeiling: 8_000 }), 0);
});
