import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalUrl, collapseLineages, countsAsCorroboration, evidenceClass, originType, wireOfByline } from "../src/index.ts";
import { prose } from "./fixtures.ts";

test("canonical URLs drop tracking, www, amp and trailing slashes, and sort the query", () => {
  assert.equal(canonicalUrl("https://www.example.com/a/b/?utm_source=x&z=2&a=1"), "https://example.com/a/b?a=1&z=2");
  assert.equal(canonicalUrl("https://amp.example.com/story/amp/"), "https://example.com/story");
  assert.equal(canonicalUrl("https://example.com:443/x"), "https://example.com/x");
  assert.equal(canonicalUrl("ftp://example.com/x"), null);
  assert.equal(canonicalUrl("not a url"), null);
});

test("wire bylines match on word boundaries", () => {
  assert.equal(wireOfByline("By Jane Roe, Reuters"), "reuters");
  assert.equal(wireOfByline("Capital Markets Desk"), null);
});

test("origin type: official, aggregator, press release, wire copy on another site", () => {
  assert.equal(originType({ url: "https://stats.example.gov/table", text: "x" }), "official_data");
  assert.equal(originType({ url: "https://news.google.com/a", text: "x" }), "aggregator");
  assert.equal(originType({ url: "https://co.example/news", text: "FOR IMMEDIATE RELEASE Example Co today" }), "press_release");
  assert.equal(originType({ url: "https://paper.example/story", text: "LONDON (Reuters) - Prices rose" }), "republication");
  assert.equal(originType({ url: "https://paper.example/story", text: "Our reporter visited" }), "original");
});

test("evidence class follows origin and lineage position", () => {
  assert.equal(evidenceClass({ origin: "official_data", independence: "independent", firstInLineage: true }), "primary_source");
  assert.equal(evidenceClass({ origin: "official_data", independence: "duplicate", firstInLineage: false }), "repetition");
  assert.equal(evidenceClass({ origin: "original", independence: "independent", firstInLineage: true }), "independent_corroboration");
  assert.equal(evidenceClass({ origin: "original", independence: "independent", firstInLineage: true, speculative: true }), "speculation");
});

test("ten copies of one story collapse to one lineage", async () => {
  const story = prose("alpha");
  const docs = [
    { id: "a", url: "https://one.example/story", text: story },
    { id: "b", url: "https://www.one.example/story/?utm_source=feed", text: prose("zzz") },
    { id: "c", url: "https://two.example/copy", text: story },
    { id: "d", url: "https://three.example/near", text: `${story} one extra line` },
    { id: "e", url: "https://four.example/own", text: prose("beta") },
  ];
  const { results } = await collapseLineages(docs);
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.equal(by.a!.independence, "independent");
  assert.deepEqual([by.b!.tier, by.b!.lineageRoot], ["canonical_url", "a"]);
  assert.deepEqual([by.c!.tier, by.c!.independence], ["content_hash", "duplicate"]);
  assert.deepEqual([by.d!.tier, by.d!.lineageRoot], ["near_duplicate", "a"]);
  assert.equal(by.e!.independence, "independent");
  assert.equal(results.filter(countsAsCorroboration).length, 2);
});

test("a shared long quote is shared origin; thin pages are unknown", async () => {
  const quote = `"${"the council voted to extend the northern line through the river district by twenty twenty eight"}"`;
  const { results } = await collapseLineages([
    { id: "a", url: "https://one.example/a", text: `${prose("gamma")} ${quote}` },
    { id: "b", url: "https://two.example/b", text: `${prose("delta")} ${quote}` },
    { id: "c", url: "https://three.example/c", text: "too short to judge" },
  ]);
  assert.deepEqual([results[1]!.independence, results[1]!.tier, results[1]!.lineageRoot], ["shared_origin", "shared_quote", "a"]);
  assert.equal(results[2]!.independence, "unknown");
});

test("a republication is never independent", async () => {
  const { results } = await collapseLineages([
    { id: "a", url: "https://syndicator.example/x", text: prose("eps"), republishesUrl: "https://origin.example/original" },
    { id: "b", url: "https://other.example/y", text: prose("zeta"), origin: "republication" },
  ]);
  assert.deepEqual([results[0]!.independence, results[0]!.lineageRoot], ["shared_origin", "https://origin.example/original"]);
  assert.equal(results[1]!.independence, "unknown");
});

test("an ambiguous pair leaves the later source unknown, never independent", async () => {
  const base = prose("eta", 100);
  const half = `${base.split(" ").slice(0, 70).join(" ")} ${prose("theta", 30)}`;
  const { results, ambiguous } = await collapseLineages([
    { id: "a", url: "https://one.example/a", text: base },
    { id: "b", url: "https://two.example/b", text: half },
  ]);
  assert.equal(ambiguous.length, 1);
  assert.deepEqual([results[1]!.independence, results[1]!.tier], ["unknown", "ambiguous"]);
});
