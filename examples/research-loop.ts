// A complete research loop wired around evergreen-research, runnable offline:
//   node examples/research-loop.ts
// `search` and `extract` are fakes here. Swap in your search API (see examples/firecrawl.ts) and your model.
// The library owns every decision: what counts as a source, when to stop, how confident the answer may be.
import {
  applyRound,
  budgetFor,
  capJudgments,
  collapseLineages,
  computeLedger,
  evidenceClass,
  newSubQ,
  originType,
  rankCandidates,
  renderHeader,
  roundFits,
  remaining,
  sufficiency,
  termsOf,
  type EvidenceCard,
  type IssuedQuery,
  type KeyJudgment,
  type SubQuestion,
} from "../src/index.ts";

// ---- your adapters (fakes) ----
interface Hit {
  url: string;
  title: string;
  description: string;
  markdown: string;
}
const STORY = "Harbourline Transit said weekday ridership rose 12 percent in 2025, driven by the new northern line and lower fares for students and seniors. ".repeat(3);
const AUDIT = "The independent audit office found that Harbourline Transit counts transfers as new trips; on a comparable basis weekday ridership rose 4 percent in 2025. ".repeat(3);
async function search(query: string): Promise<Hit[]> {
  return [
    { url: "https://harbourlinetransit.example/reports/2025-annual.pdf", title: "2025 annual ridership report", description: `Harbourline Transit ridership ${query}`, markdown: STORY },
    { url: "https://daily.example/news/ridership-up", title: "Ridership up 12% says Harbourline Transit", description: "Harbourline Transit ridership", markdown: STORY },
    { url: "https://audit.example.gov/reports/transit-2025", title: "Audit of transit ridership counting", description: "Harbourline Transit ridership audit", markdown: AUDIT },
    { url: "https://seo.example/best-transit", title: "10 best transit apps compared 2026", description: "transit ridership", markdown: "listicle" },
  ];
}
/** Your extraction model: claims with stances and numbers from one page. */
async function extract(hit: Hit, sub: SubQuestion): Promise<Array<Pick<EvidenceCard, "claim" | "stance" | "numbers">>> {
  const pct = /rose (\d+) percent/.exec(hit.markdown);
  if (!pct) return [];
  return [{ claim: `Harbourline Transit weekday ridership rose ${pct[1]} percent in 2025`, stance: "supports", numbers: [{ value: Number(pct[1]), unit: "%", asOf: "2025" }] }];
}

// ---- the loop ----
const now = Date.now();
const subs: SubQuestion[] = [{ id: "q1", text: "How much did Harbourline Transit weekday ridership grow in 2025?", contested: false, evidenceRule: "primary_first", timeSensitivity: "recent" }];
const caps = budgetFor("focused");
const spent = { searches: 0, fetches: 0, modelCalls: 0, rounds: 0 };
let states = subs.map((s) => newSubQ(s.id));
const cards: EvidenceCard[] = [];
const queries: IssuedQuery[] = [];
const read = new Set<string>();
const disagreementIn = new Set<string>();

for (let round = 1; ; round++) {
  const open = subs.filter((s) => states.find((x) => x.id === s.id && !x.closed));
  const before = new Set(cards.map((c) => c.lineageRoot));
  for (const sub of open) {
    const hits = await search(sub.text);
    queries.push({ round, subQuestionId: sub.id, counter: false });
    spent.searches++;
    // 1. rank: documents and the maker's own site first, SEO roundups last, irrelevant never read
    const ranked = rankCandidates(hits, termsOf(sub.text, ["Harbourline Transit"])).filter((r) => r.relevance > 0).slice(0, 3);
    // 2. lineage: copies of one story are one source
    const { results } = await collapseLineages(ranked.map((r) => ({ id: r.item.url, url: r.item.url, text: r.item.markdown, origin: originType({ url: r.item.url, text: r.item.markdown }) })));
    for (const r of ranked) {
      if (read.has(r.item.url)) continue;
      read.add(r.item.url);
      spent.fetches++;
      spent.modelCalls++;
      const lin = results.find((x) => x.id === r.item.url)!;
      const origin = originType({ url: r.item.url, text: r.item.markdown });
      for (const c of await extract(r.item, sub)) {
        cards.push({
          ...c,
          id: `card${cards.length + 1}`,
          subQuestionId: sub.id,
          sourceId: r.item.url,
          lineageRoot: lin.lineageRoot,
          independence: lin.independence,
          originType: origin,
          evidenceClass: evidenceClass({ origin, independence: lin.independence, firstInLineage: lin.lineageRoot === lin.id }),
          publisher: new URL(r.item.url).hostname,
          publishedAt: now - 30 * 86_400_000,
        });
      }
    }
  }
  // 3. ledger and stop rule
  const ledger = computeLedger({ round, subQuestions: open, cards, queries, counterSources: new Set() });
  const deltas = ledger.map((e) => ({
    subQuestionId: e.subQuestionId,
    roots: [...new Set(cards.filter((c) => c.subQuestionId === e.subQuestionId).map((c) => c.lineageRoot))].filter((r) => !before.has(r)),
    numbers: e.numbers.map((n) => `${n.value}${n.unit ?? ""}`),
    claims: [],
    contradictions: e.disagreement ? 1 : 0,
    cards: e.cards,
    queries: e.queries,
    supported: sufficiency(e),
  }));
  for (const e of ledger) if (e.disagreement) disagreementIn.add(e.subQuestionId);
  spent.rounds++;
  const left = remaining(caps, spent);
  const r = applyRound(states, deltas, { round, maxRounds: caps.rounds, budgetOk: roundFits(left), timeOk: true });
  states = r.subs;
  console.log(`round ${round}:`, ledger.map((e) => ({ roots: e.independentRoots, kindMet: e.requiredKindMet, disagreement: e.disagreement?.kind ?? null })), "→", r.reason);
  if (!r.continue) break;
}

// 4. the model writes a judgment and proposes a band; code caps it against the evidence
const proposed: KeyJudgment = { id: "k1", text: "Weekday ridership grew about 12% in 2025.", band: "high", basis: [], cardIds: cards.map((c) => c.id).slice(0, 2), volatility: "slow", importance: 3, decisionLinked: false };
const { judgments, findings } = capJudgments({ judgments: [proposed], cards: new Map(cards.map((c) => [c.id, c])), sensitivity: new Map([["q1", "recent"]]), now, disagreementIn });
console.log("proposed band:", proposed.band, "→ capped:", judgments[0]!.band, findings.map((f) => f.cap));
console.log("stop:", states.map((s) => `${s.id} ${s.stopReason}`).join(", "));

// 5. months later, recall it with a header code renders
console.log(renderHeader({ formedAt: now, lastLookAt: now, now: now + 400 * 86_400_000, volatility: "slow", importance: 3, decisionLinked: true, confidence: judgments[0]!.band ?? "unrated", scope: "full" }));
