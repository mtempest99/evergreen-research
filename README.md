# evergreen-research

**The deterministic core of a deep research agent that knows when it has found enough, how sure it may be, and when its conclusions have gone stale.**

Most "deep research" agents search until a token budget runs out, count ten copies of one press release as ten sources, report whatever confidence the model felt, and then forget everything, or worse, repeat last year's answer as if it were current. This library is the code that sits around the model and stops all four:

- **Source independence (lineage).** Canonical URLs, content hashes, near-duplicate shingles, shared quotes, wire-service bylines and republication links collapse syndicated copies into one source. Only independent roots corroborate.
- **A stop rule based on sufficiency, not budget.** A sub-question is *supported* at 2+ independent roots, the required kind of source (primary, official data or academic) and a counter-search when it is contested or about the future. Otherwise it closes *not established*, *disputed*, *not found* or *search failed*, and says which.
- **Confidence caps that only lower.** The model proposes a band; code checks it against the evidence (age, independence, primary sources, ignored contradictions, failed entailment) and can only take it down.
- **Evergreen knowledge.** Read-time freshness by volatility, dormancy for things nobody uses, a code-rendered "I concluded this in March; last looked in June" header, a ban on "currently" for stale conclusions, and **delta updates** in which one source can never reverse a conclusion.

TypeScript · zero runtime dependencies · no I/O, no model calls, no clock · Node, Bun, Deno, Cloudflare Workers, browsers · MIT

```ts
const ledger = computeLedger({ round, subQuestions, cards, queries, counterSources });
const step = applyRound(states, toDeltas(ledger), { round, maxRounds: 3, budgetOk, timeOk });
if (!step.continue) {
  const { judgments } = capJudgments({ judgments: proposed, cards, sensitivity, now });
  //  "high" → "medium": the 12% figure came from one story syndicated twice, and an audit says 4%
}
```

---

## Why

A research agent is a loop: plan sub-questions → search → read → extract claims → decide whether to keep going → write → check. Frameworks give you the loop. Models give you the reading and the writing. **The decisions in between are where research agents go wrong**, and they are exactly the decisions a model should not make about its own work:

| Decision | What usually happens | What this library does |
|---|---|---|
| Is this a new source? | Count URLs | Count **lineage roots**. Wire copies, syndication, AMP pages, tracking-parameter variants and near-duplicates are one source |
| Have we found enough? | Stop when tokens or rounds run out | Stop when the **sufficiency bar** is met, when a round adds nothing new, or when a contradiction survives a second look |
| How sure are we? | Whatever the model wrote | The model's band, **capped** by evidence age, independence, primary sources and unanswered contradictions |
| Which results to read? | Search order | **Relevance + structural quality**: documents, PDFs, papers and the maker's own site first, "10 best… 2026" roundups last, irrelevant never |
| Is last month's answer still true? | Re-research from scratch, or nothing | **Read-time freshness** plus a **delta pass** over only the window since the last look, at a fraction of the cost |
| Should new evidence change it? | The newest article wins | Every prior finding needs an explicit outcome; **one lineage can never revise or reverse**; pressure without new information changes nothing |

The model proposes: queries, claims, judgments, verdicts. Code decides what counts, when to stop and how confident to be. Every rule is a pure function you can test, log and replay.

It was extracted from **Athena**, a personal AI agent on Cloudflare Workers. Athena ran deep research and kept a long-lived store of conclusions that were refreshed in the background: delta passes over Firecrawl search, re-fetches by content hash, and reassessment when a news alert touched a conclusion's cruxes.

## Install

```bash
npm install github:mtempest99/evergreen-research
```

## What's inside

| Module | Functions | Purpose |
|---|---|---|
| `lineage` | `collapseLineages`, `canonicalUrl`, `originType`, `evidenceClass`, `contentHash`, `wireOfByline` | Ten sites carrying one story → one source |
| `ledger` | `computeLedger`, `sufficiency`, `findDisagreement`, `branchTest`, `keyTerms`, `entitiesIn` | What each sub-question holds after a round; when a disagreement deserves its own search |
| `stop` | `applyRound`, `newSubQ`, `capOutcome`, `notFound` | Supported / not established / disputed / not found / search failed / caps |
| `caps` | `capJudgments`, `findCaps`, `applyCaps`, `unrepresentedConflicts`, `independentRoots` | Confidence that can only go down |
| `entailment` | `entailmentItems`, `spanAround`, `batches`, `tally`, `applyEntailment` | Check each cited fact against its source passage; downgrade what fails |
| `rank` | `rankCandidates`, `relevance`, `sourceQuality`, `hostOwnedBy`, `evidenceAuthority`, `aggregatorLike` | Search-result ordering without a domain list |
| `queries` | `validateQuery`, `acceptProposals`, `disagreementQuery`, `sourceKindQuery`, `normQuery` | Model-proposed follow-ups, validated by code |
| `budget` | `budgetFor`, `effectiveCaps`, `remaining`, `roundFits`, `dynamicCeiling` | Search, fetch, model-call, money and wall-time vectors; output ceilings that protect the checks |
| `freshness` | `freshnessState`, `nextLookAt`, `renderHeader`, `presentTenseViolation`, `dateTheFraming` | Fresh → ageing → stale → dormant, computed when read |
| `delta` | `tbsFor`, `validateOutcomes`, `attachOutcomes`, `guardDelta`, `escalation`, `contentChanged` | Cheap updates of what you already know |
| `reassess` | `stage0`, `renderReviewCard`, `applyVerdict`, `probeQueries`, `probeAllowed` | "Is this still true?": triggered by new items or a person asking |

## The research loop

[`examples/research-loop.ts`](examples/research-loop.ts) runs offline with a fake search and extractor:

```bash
node examples/research-loop.ts
```

```text
round 1: [ { roots: 2, kindMet: true, disagreement: 'number' } ] → novelty
round 2: [ { roots: 2, kindMet: true, disagreement: 'number' } ] → cap_rounds
proposed band: high → capped: medium [ 'single_lineage', 'unrepresented_conflict' ]
stop: q1 disputed
```

The transit operator's annual report says weekday ridership rose 12%. A newspaper repeats it word for word, and an audit office says 4% on a like-for-like basis. A naive agent sees three sources, two of which agree. This library sees two lineages that disagree on a number. It gives the disagreement its extra round, closes the sub-question **disputed**, and caps the model's "high" to **medium**: the 12% rests on one story, and the write-up ignored the audit.

The pieces, in order:

```ts
import { rankCandidates, termsOf, collapseLineages, originType, evidenceClass, computeLedger, sufficiency, applyRound, newSubQ } from "evergreen-research";

// 1. Rank what search returned: relevance decides IF a page is read, structure decides the order.
const ranked = rankCandidates(hits, termsOf(sub.text, ["Harbourline Transit"])).filter((r) => r.relevance > 0);

// 2. Collapse copies. Put sources you already hold first, so re-reads join their lineage.
const { results, ambiguous } = await collapseLineages(ranked.map((r) => ({ id: r.item.url, url: r.item.url, text: r.item.markdown })));
// `ambiguous` pairs (Jaccard 0.5–0.8) are left `unknown`: never silently independent. Adjudicate them with a model if you like.

// 3. Your model extracts claims → EvidenceCards carrying lineageRoot, independence and evidenceClass.

// 4. The ledger: roots, required source kind, counter-search, disagreements, numbers and names.
const ledger = computeLedger({ round, subQuestions: open, cards, queries, counterSources });

// 5. The stop rule.
const step = applyRound(states, ledger.map((e) => ({ subQuestionId: e.subQuestionId, roots: newRoots(e), numbers: [], claims: [], contradictions: e.disagreement ? 1 : 0, cards: e.cards, queries: e.queries, supported: sufficiency(e) })), { round, maxRounds: 3, budgetOk, timeOk });
```

### Follow-up queries: the model proposes, code disposes

```ts
const { accepted, dropped } = acceptProposals(modelProposals, { subQuestions, open: step.open, issued, slots: 3, scrub: stripPersonalDetails });
// dropped: [{ subQuestionId: "q1", reason: "unanchored" | "duplicate" | "url" | "privacy" | "unknown_sub" | "over_cap" }]

disagreementQuery(sub, ledgerEntry);   // "Harbourline Transit ridership grew 12 4 %": aimed at the common primary source
sourceKindQuery(sub, "data");          // "harbourline transit ridership grow official statistics"
```

Queries containing URLs are refused, so a page the agent read can't steer it to a domain of its choosing. Your `scrub` decides what never leaves your system.

## Confidence caps

```ts
const { judgments, findings } = capJudgments({ judgments: proposed, cards, sensitivity, now, sentences, disagreementIn, supportLost });
```

| Cap | Fires when | Effect |
|---|---|---|
| `timing` | Newest evidence is older than the question's time sensitivity allows (live 7 d, current 90 d, recent 2 y), or undated | at most `medium` |
| `single_lineage` | `high` with fewer than 2 independent lineage roots | at most `medium_high` |
| `no_primary_source` | `high` with no primary source among those roots | at most `medium_high` |
| `unrepresented_conflict` | Independent contradicting evidence (or a ledger disagreement) that the judgment doesn't cite, list as an alternative, hedge, or answer in a "case against" section | one band lower |
| `support_lost` | Every fact sentence the judgment rests on failed the entailment check | one band lower |

Caps never raise, and they are never loosened because they fire often. Frequent firing is the honest finding of thin, undated or single-family evidence.

## Evergreen knowledge

Conclusions don't have an expiry date. They have a **volatility**, and freshness is computed when they are read:

| Volatility | Fresh for | Then ageing until | Example |
|---|---|---|---|
| `fixed` | always | — | A historical fact |
| `slow` | 12 months | 24 months | A company's business model |
| `medium` | 3 months | 6 months | A market's leading products |
| `fast` | 14 days | 6 weeks | A model's price |
| `live` | 1 day | — | An exchange rate |

Low-importance conclusions nobody has asked about for 180 days go **dormant**, so you stop paying to keep them fresh. Important or decision-linked conclusions never do.

```ts
renderHeader({ formedAt, lastLookAt, now, volatility: "fast", importance: 4, decisionLinked: false, confidence: "likely", scope: "delta" });
// "In March 2026 I concluded this (likely); I last looked on 12 May 2026, against newer sources. It is getting old."

presentTenseViolation(reply, "ageing");   // "currently" → flag it
dateTheFraming(reply, formedAt);          // "currently" → "as of March 2026"
```

The header is rendered by code and attached to the recalled conclusion, so the model can't drop it. The post-check catches the most common way RAG systems mislead: stating old retrieved facts in the present tense.

### Delta updates

```ts
const tbs = tbsFor(lastLookAt, now);                        // "qdr:m": search only the window since the last look
const { outcomes, missing, invalid } = validateOutcomes(priorFindings, modelOutcomes, newCardIds);
// missing: findings the model didn't account for: never defaulted to "unchanged"
// invalid: "strengthened"/"weakened"/"contradicted"/"superseded" without a citation to new evidence

guardDelta({ delta: "reversed", independentRoots: 1 });     // → { delta: "weakened", guarded: true }
escalation({ judgments, now });                              // suggests (never starts) a full re-run
```

A delta pass runs on the `update` budget (one round, 6 searches, 8 fetches), a fraction of a full run. It suggests a full re-run when a conclusion is stale beyond twice its threshold, more than half its evidence changed, or a decision-linked conclusion reversed.

### Reassessment

When something new arrives (a news alert, a changed page, someone asking "is that still true?"):

1. `stage0` is a code join. Only conclusions whose cited evidence, cruxes or signposts the new items touch go further, at most 3 per job.
2. A cheap classifier labels each item (you supply it).
3. A stronger model reads `renderReviewCard` (the prior conclusion verbatim and dated, then the evidence in date order) and returns one verdict.
4. `applyVerdict` enforces the guards. One lineage can't revise or reverse. **Pushback without new information changes nothing.** `strengthened` raises the band by one step at most, and a revision without replacement text becomes `needs_research`.
5. A guarded revision can earn a rate-limited corroboration probe: two searches built by `probeQueries` from public crux text.

## Search providers and models

Nothing here calls the network. Bring your own:

- **Search and scraping:** [Firecrawl](https://firecrawl.dev) (cloud or self-hosted; see [`examples/firecrawl.ts`](examples/firecrawl.ts)), Tavily, Exa, Brave Search, SearXNG, Bing, or your own crawler. Lineage and ranking need only `url`, `title`, `description` and page text.
- **Models:** any LLM for planning, extraction, writing and verdicts. Athena used OpenAI and open-weight models on Ollama and Workers AI. Entailment and item classification are designed for a small, cheap model in batches of 12. Pair them with [confident-decisions](https://github.com/mtempest99/confident-decisions) to gate those calls on calibrated confidence.
- **Storage:** anything. Every input and output is plain JSON-shaped data, and money is integer micros.

## Design principles

1. **The model proposes, code decides.** Every branch that decides what counts, when to stop and how confident to be is deterministic and testable.
2. **Count lineages, not pages.** Only `independent` corroborates; `unknown` never does.
3. **Say what you didn't find.** `not_found`, `not_established` (with its reason) and `search_failed` are results, not silence.
4. **Caps only lower.** No rule here can raise a model's confidence.
5. **Freshness is computed, not stored.** A conclusion's state depends on when you read it.
6. **One story can't change your mind.** Revisions need independent evidence; disagreement alone is not evidence.
7. **No domain lists.** Quality signals are structural (path shape, host ownership, title patterns), so nothing is topic-specific.

## Development

```bash
npm install
npm test          # node --test, 43 tests, no network
npm run typecheck
npm run build     # dist/ with .d.ts
node examples/research-loop.ts
```

Node 22.18+ runs the TypeScript sources directly. The package builds to `dist/` on install.

## Licence

MIT © 2026 Mark Tempest
