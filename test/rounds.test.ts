import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRound, branchDecision, branchTest, computeLedger, entitiesIn, findDisagreement, keyTerms, newSubQ, sufficiency, type RoundCaps } from "../src/index.ts";
import { card, sub } from "./fixtures.ts";

const caps = (round: number, p: Partial<RoundCaps> = {}): RoundCaps => ({ round, maxRounds: 3, budgetOk: true, timeOk: true, ...p });

test("key terms and entities", () => {
  assert.deepEqual(keyTerms("How much did Harbourline Transit ridership grow in 2025?"), ["harbourline", "transit", "ridership", "grow"]);
  assert.deepEqual(entitiesIn("The Harbourline Transit Authority said Mayor Ada Quill approved it."), ["Harbourline Transit Authority", "Mayor Ada Quill"]);
});

test("ledger: two independent roots plus a primary source meets the bar", () => {
  const s = sub({ evidenceRule: "primary_first" });
  const cards = [card(), card({ lineageRoot: "r2", evidenceClass: "primary_source", originType: "official_data" }), card({ lineageRoot: "r2", independence: "duplicate" })];
  const [e] = computeLedger({ round: 1, subQuestions: [s], cards, queries: [{ round: 1, subQuestionId: "q1", counter: false }], counterSources: new Set() });
  assert.equal(e!.independentRoots, 2);
  assert.equal(e!.requiredKindMet, true);
  assert.equal(e!.search, "succeeded");
  assert.deepEqual(sufficiency(e!), { met: true, reason: null });
});

test("ledger: missing kind, too few roots and a due counter-search each block sufficiency", () => {
  const one = computeLedger({ round: 1, subQuestions: [sub()], cards: [card()], queries: [], counterSources: new Set() })[0]!;
  assert.equal(sufficiency(one).reason, "too_few_independent_sources");
  const noKind = computeLedger({ round: 1, subQuestions: [sub({ evidenceRule: "academic_first" })], cards: [card(), card()], queries: [], counterSources: new Set() })[0]!;
  assert.equal(sufficiency(noKind).reason, "required_source_kind_missing");
  const future = computeLedger({ round: 1, subQuestions: [sub({ text: "Will Harbourline Transit ridership recover by 2028?" })], cards: [card(), card()], queries: [], counterSources: new Set() })[0]!;
  assert.equal(future.counterNeeded, true);
  assert.equal(sufficiency(future).reason, "counter_not_run");
});

test("counter-search result is read from the cards it found", () => {
  const c = card({ stance: "contradicts", sourceId: "counter1" });
  const [e] = computeLedger({ round: 1, subQuestions: [sub({ contested: true })], cards: [card(), c], queries: [{ round: 1, subQuestionId: "q1", counter: true }], counterSources: new Set(["counter1"]) });
  assert.equal(e!.counter, "contradicting");
});

test("disagreement: two values of one quantity from different roots, but not rounding, not two dates, not years", () => {
  const a = card({ claim: "Harbourline Transit ridership grew 12 percent", numbers: [{ value: 12, unit: "%" }] });
  const b = card({ claim: "Harbourline Transit ridership grew 4 percent", numbers: [{ value: 4, unit: "%" }] });
  const d = findDisagreement([a, b]);
  assert.equal(d?.kind, "number");
  assert.deepEqual(d?.values, [12, 4]);
  const close = card({ claim: "Harbourline Transit ridership grew 12.3 percent", numbers: [{ value: 12.3, unit: "%" }] });
  assert.equal(findDisagreement([a, close]), null);
  const dated = card({ claim: "Harbourline Transit ridership grew 4 percent", numbers: [{ value: 4, unit: "%", asOf: "2024" }] });
  assert.equal(findDisagreement([{ ...a, numbers: [{ value: 12, unit: "%", asOf: "2025" }] }, dated]), null);
});

test("disagreement: opposite stances from different roots", () => {
  const d = findDisagreement([card(), card({ stance: "contradicts" })]);
  assert.equal(d?.kind, "stance");
  assert.equal(findDisagreement([card({ lineageRoot: "x" }), card({ lineageRoot: "x", stance: "contradicts" })]), null);
});

test("the contradiction branch runs only when all four conditions hold", () => {
  const d = findDisagreement([card(), card({ stance: "contradicts" })])!;
  const t = branchTest(d, { contested: true, hasLinkCandidate: false, disagreementQuery: true, searchesLeft: 1, fetchesLeft: 3, otherOpen: 1 });
  assert.equal(branchDecision(t), true);
  assert.equal(branchDecision({ ...t, budget: false }), false);
  assert.equal(branchDecision(branchTest(d, { contested: false, hasLinkCandidate: true, disagreementQuery: true, searchesLeft: 5, fetchesLeft: 5, otherOpen: 0 })), false);
});

test("stop: a sub-question meeting the bar closes supported", () => {
  const r = applyRound([newSubQ("q1")], [{ subQuestionId: "q1", roots: ["a", "b"], numbers: [], claims: ["x"], contradictions: 0, cards: 2, queries: 1, supported: { met: true, reason: null } }], caps(1));
  assert.equal(r.subs[0]!.stopReason, "supported");
  assert.equal(r.continue, false);
  assert.equal(r.reason, "supported");
});

test("stop: below the bar with new roots keeps going; nothing new closes not_established", () => {
  const below = { met: false, reason: "too_few_independent_sources" } as const;
  const r1 = applyRound([newSubQ("q1")], [{ subQuestionId: "q1", roots: ["a", "b"], numbers: [], claims: [], contradictions: 0, cards: 2, queries: 1, supported: { met: false, reason: "counter_not_run" } }], caps(1));
  assert.equal(r1.continue, true);
  const r2 = applyRound(r1.subs, [{ subQuestionId: "q1", roots: ["a"], numbers: [], claims: [], contradictions: 0, cards: 0, queries: 1, supported: below }], caps(2));
  assert.equal(r2.subs[0]!.stopReason, "not_established");
  assert.equal(r2.reason, "not_established");
});

test("stop: never found anything is not_found; no search ever answered is search_failed", () => {
  const r = applyRound([newSubQ("q1"), newSubQ("q2")], [
    { subQuestionId: "q1", roots: [], numbers: [], claims: [], contradictions: 0, cards: 0, queries: 2, searchesOk: 2 },
    { subQuestionId: "q2", roots: [], numbers: [], claims: [], contradictions: 0, cards: 0, queries: 2, searchesOk: 0 },
  ], caps(1));
  assert.deepEqual(r.subs.map((s) => s.stopReason), ["not_found", "search_failed"]);
  assert.equal(r.reason, "not_found");
});

test("stop: a contradiction gets one more round, then the claim is disputed", () => {
  const d = { subQuestionId: "q1", roots: ["a", "b"], numbers: [], claims: ["x"], contradictions: 1, cards: 2, queries: 1 };
  const r1 = applyRound([newSubQ("q1")], [d], caps(1));
  assert.equal(r1.continue, true);
  const r2 = applyRound(r1.subs, [{ ...d, roots: ["c", "d"] }], caps(2));
  assert.equal(r2.subs[0]!.stopReason, "disputed");
  assert.equal(r2.reason, "disputed");
});

test("stop: caps always stop, and open sub-questions holding cards close not_established", () => {
  const d = { subQuestionId: "q1", roots: ["a", "b"], numbers: [], claims: [], contradictions: 0, cards: 2, queries: 1, supported: { met: false, reason: "counter_not_run" as const } };
  const r = applyRound([newSubQ("q1"), newSubQ("q2")], [d, { ...d, subQuestionId: "q2", cards: 0, supported: undefined }], caps(1, { budgetOk: false }));
  assert.equal(r.reason, "cap_budget");
  assert.deepEqual(r.subs.map((s) => s.stopReason), ["not_established", "cap_budget"]);
  assert.equal(applyRound([newSubQ("q1")], [{ ...d, supported: undefined }], caps(3)).reason, "cap_rounds");
});
