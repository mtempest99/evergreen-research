import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEntailment, batches, capJudgments, entailmentItems, spanAround, tally, type EvidenceCard, type Sentence, type TimeSensitivity } from "../src/index.ts";
import { card, DAY, judgment, NOW } from "./fixtures.ts";

const map = (cs: EvidenceCard[]) => new Map(cs.map((c) => [c.id, c]));
const sens = (t: TimeSensitivity) => new Map([["q1", t]]);

test("high confidence on a single lineage is capped to medium_high", () => {
  const a = card({ lineageRoot: "r" });
  const b = card({ lineageRoot: "r", independence: "duplicate" });
  const { judgments, findings } = capJudgments({ judgments: [judgment({ cardIds: [a.id, b.id] })], cards: map([a, b]), sensitivity: sens("timeless"), now: NOW });
  assert.equal(judgments[0]!.band, "medium_high");
  assert.deepEqual(findings.map((f) => f.cap), ["single_lineage"]);
  assert.ok(judgments[0]!.basis.includes("single_lineage"));
});

test("high confidence also needs a primary source among the roots", () => {
  const a = card();
  const b = card();
  const r = capJudgments({ judgments: [judgment({ cardIds: [a.id, b.id] })], cards: map([a, b]), sensitivity: sens("timeless"), now: NOW });
  assert.deepEqual(r.findings.map((f) => f.cap), ["no_primary_source"]);
  const p = card({ evidenceClass: "primary_source" });
  const ok = capJudgments({ judgments: [judgment({ cardIds: [a.id, p.id] })], cards: map([a, p]), sensitivity: sens("timeless"), now: NOW });
  assert.equal(ok.judgments[0]!.band, "high");
  assert.equal(ok.findings.length, 0);
});

test("evidence too old for the question's time sensitivity caps at medium; undated counts as too old", () => {
  const old = card({ publishedAt: NOW - 200 * DAY });
  const p = card({ evidenceClass: "primary_source", publishedAt: NOW - 150 * DAY });
  const r = capJudgments({ judgments: [judgment({ cardIds: [old.id, p.id] })], cards: map([old, p]), sensitivity: sens("current"), now: NOW });
  assert.equal(r.judgments[0]!.band, "medium");
  const undated = card({ publishedAt: null });
  const u = capJudgments({ judgments: [judgment({ band: "medium_high", cardIds: [undated.id] })], cards: map([undated]), sensitivity: sens("live"), now: NOW });
  assert.equal(u.judgments[0]!.band, "medium");
  const fine = capJudgments({ judgments: [judgment({ band: "medium", cardIds: [old.id] })], cards: map([old]), sensitivity: sens("recent"), now: NOW });
  assert.equal(fine.findings.length, 0);
});

test("independent contradicting evidence the write-up ignores costs one band", () => {
  const a = card();
  const p = card({ evidenceClass: "primary_source" });
  const con = card({ stance: "contradicts" });
  const k = judgment({ cardIds: [a.id, p.id] });
  const r = capJudgments({ judgments: [k], cards: map([a, p, con]), sensitivity: sens("timeless"), now: NOW });
  assert.deepEqual(r.findings.map((f) => [f.cap, f.cardId]), [["unrepresented_conflict", con.id]]);
  assert.equal(r.judgments[0]!.band, "medium_high");
  const answered: Sentence = { id: "s1", type: "analysis", text: "Against this…", cites: [con.id], section: "case_against", status: "kept" };
  assert.equal(capJudgments({ judgments: [k], cards: map([a, p, con]), sensitivity: sens("timeless"), now: NOW, sentences: [answered] }).findings.length, 0);
  assert.equal(capJudgments({ judgments: [{ ...k, alternatives: ["Fares fell"] }], cards: map([a, p, con]), sensitivity: sens("timeless"), now: NOW }).findings.length, 0);
});

test("caps never raise and never go below low", () => {
  const a = card({ publishedAt: null });
  const con = card({ stance: "contradicts" });
  const r = capJudgments({ judgments: [judgment({ band: "low", cardIds: [a.id] })], cards: map([a, con]), sensitivity: sens("live"), now: NOW, supportLost: new Set(["k1"]) });
  assert.equal(r.judgments[0]!.band, "low");
  assert.deepEqual([...r.judgments[0]!.capsApplied!].sort(), ["support_lost", "timing", "unrepresented_conflict"]);
});

test("entailment: items, batches, tally and application", async () => {
  const text = `${"x".repeat(2000)}QUOTE${"y".repeat(2000)}`;
  assert.equal(spanAround(text, { start: 2000, end: 2005 }, 10), `${"x".repeat(40)}QUOTE${"y".repeat(40)}`);
  const s: Sentence[] = [
    { id: "f1", type: "fact", text: "Ridership grew 12%.", cites: ["c1"], section: "bottom_line", status: "kept" },
    { id: "f2", type: "fact", text: "Fares fell.", cites: ["c2"], section: "bottom_line", status: "kept" },
    { id: "a1", type: "analysis", text: "So demand is back.", cites: ["c1"], section: "bottom_line", status: "kept" },
  ];
  const items = await entailmentItems(s, async (id) => (id === "c1" ? "passage" : null));
  assert.deepEqual(items.map((i) => i.sentenceId), ["f1"]);
  assert.equal(batches([1, 2, 3, 4, 5], 2).length, 3);
  const t = tally(items, [{ sentenceId: "f1", verdict: "not_supported" }, { sentenceId: "f1", verdict: "supported" }, { sentenceId: "zz", verdict: "not_supported" }]);
  assert.deepEqual(t, { checked: 1, flagged: ["f1"], unclear: 0 });
  const k = judgment({ cardIds: ["c1"] });
  const r = applyEntailment({ sentences: s, judgments: [k], flagged: t.flagged, checked: true });
  assert.equal(r.sentences[0]!.type, "analysis");
  assert.equal(r.sentences[0]!.status, "downgraded");
  assert.deepEqual([...r.supportLost], ["k1"]);
  const kept = applyEntailment({ sentences: s, judgments: [k], flagged: t.flagged, adjudicated: [{ sentenceId: "f1", action: "keep" }], checked: true });
  assert.equal(kept.supportLost.size, 0);
  assert.deepEqual(applyEntailment({ sentences: s, judgments: [k], flagged: ["f1"], checked: false }).sentences, s);
});
