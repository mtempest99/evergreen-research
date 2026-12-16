import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptProposals, aggregatorLike, disagreementQuery, evidenceAuthority, findDisagreement, hostOwnedBy, normQuery, rankCandidates, relevance, sourceKindQuery, sourceQuality, termsOf, validateQuery } from "../src/index.ts";
import { card, sub } from "./fixtures.ts";

const terms = termsOf("Northwind Robotics battery cell energy density", ["Northwind Robotics"]);

test("relevance: shared words count one, named entities three, filler nothing", () => {
  assert.equal(relevance("Northwind Robotics publishes battery cell data", terms), 4 + 3);
  assert.equal(relevance("The latest overview of current research", terms), 0);
});

test("quality: documents and the maker's own site up, SEO roundups and tracking down, bounded", () => {
  assert.ok(sourceQuality({ url: "https://northwindrobotics.example/docs/cells/spec.pdf" }, terms) >= 3);
  assert.ok(sourceQuality({ url: "https://blog.example/post?utm_source=x", title: "7 Best Battery Cells I've Tested in 2026 (Ultimate Guide)" }, terms) <= -3);
  assert.equal(sourceQuality({ url: "not a url" }, terms), 0);
});

test("ranking reads documents first, drops syndicated copies, spreads hosts, never reads the irrelevant", () => {
  const ranked = rankCandidates(
    [
      { url: "https://seo.example/best", title: "10 best battery cells compared 2026", description: "Northwind Robotics battery cell energy density" },
      { url: "https://lab.example/papers/cell-density.pdf", title: "Cell energy density measurements", description: "Northwind Robotics battery cell" },
      { url: "https://lab.example/papers/other.pdf", title: "Battery cell thermal study", description: "battery cell energy" },
      { url: "https://mirror.example/a", title: "Cell energy density measurements", description: "Northwind Robotics battery cell" },
      { url: "https://news.example/a", title: "Battery news roundup", description: "battery cell energy density Northwind Robotics" },
      { url: "https://cats.example/", title: "Cat pictures", description: "kittens" },
    ],
    terms,
  );
  const urls = ranked.map((r) => r.item.url);
  assert.equal(urls[0], "https://lab.example/papers/cell-density.pdf");
  assert.ok(!urls.includes("https://mirror.example/a"));
  assert.ok(urls.indexOf("https://lab.example/papers/other.pdf") > urls.indexOf("https://news.example/a"));
  assert.equal(urls.at(-1), "https://cats.example/");
  assert.equal(ranked.at(-1)!.rank, 0);
});

test("domain ownership is structural, not a list", () => {
  assert.equal(hostOwnedBy("docs.northwind.ai", ["Northwind"]), true);
  assert.equal(hostOwnedBy("northwindcloud.com", ["Northwind"]), true);
  assert.equal(hostOwnedBy("northwind-news.com", ["Northwind"]), false);
  assert.equal(hostOwnedBy("example.co.uk", ["Example"]), true);
  assert.equal(evidenceAuthority("https://northwind.ai/pricing", ["Northwind"]), "first_party");
  assert.equal(evidenceAuthority("https://lab.example/papers/x", ["Northwind"]), "document");
  assert.equal(evidenceAuthority("https://news.example/x", ["Northwind"]), "secondary");
  assert.equal(aggregatorLike(null, "Northwind vs Southwind: which is best?"), true);
});

test("follow-up queries must be anchored, URL-free, private and new", () => {
  const s = sub();
  const issued = new Set([normQuery("Harbourline Transit ridership growth")]);
  assert.deepEqual(validateQuery("ridership Harbourline 2025 annual report", s, issued), { ok: true, text: "ridership Harbourline 2025 annual report" });
  assert.deepEqual(validateQuery("cat videos", s, issued), { ok: false, reason: "unanchored" });
  assert.deepEqual(validateQuery("site harbourline.com ridership", s, issued), { ok: false, reason: "url" });
  assert.deepEqual(validateQuery("growth ridership Transit Harbourline", s, issued), { ok: false, reason: "duplicate" });
  assert.deepEqual(validateQuery("my ridership card number", s, issued, (q) => (q.includes("my") ? null : q)), { ok: false, reason: "privacy" });
  const r = acceptProposals(
    [
      { subQuestionId: "q1", query: "Harbourline ridership audit" },
      { subQuestionId: "q1", query: "Harbourline ridership audit" },
      { subQuestionId: "q9", query: "Harbourline ridership" },
      { subQuestionId: "q1", query: "Harbourline ridership monthly" },
      { subQuestionId: "q1", query: "Harbourline ridership weekday" },
    ],
    { subQuestions: [s], open: ["q1"], issued, slots: 2 },
  );
  assert.equal(r.accepted.length, 2);
  assert.deepEqual(r.dropped.map((d) => d.reason), ["duplicate", "unknown_sub", "over_cap"]);
});

test("code builds the disagreement and source-kind queries", () => {
  const a = card({ claim: "Harbourline Transit ridership grew 12 percent", numbers: [{ value: 12, unit: "%" }] });
  const b = card({ claim: "Harbourline Transit ridership grew 4 percent", numbers: [{ value: 4, unit: "%" }] });
  const q = disagreementQuery(sub(), { disagreement: findDisagreement([a, b]) });
  assert.equal(q, "Harbourline Transit ridership grew 12 4 %");
  assert.equal(disagreementQuery(sub(), { disagreement: null }), null);
  assert.equal(sourceKindQuery(sub(), "data"), "harbourline transit ridership grow official statistics");
});
