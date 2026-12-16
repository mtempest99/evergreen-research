// The round ledger. After each search round, code works out what every open sub-question holds: independent lineage
// roots, whether the required kind of source was found, whether the counter-search ran and what it found, whether cards
// disagree, and the numbers and names seen (raw material for follow-up queries). Pure and deterministic. The sufficiency
// test here is what the stop rule closes a sub-question on. Code owns every branch; the model only ever proposes queries.
import type { EvidenceCard, EvidenceRule, SubQuestion } from "./types.ts";

export interface LedgerConfig {
  /** A sub-question is supported at this many independent lineage roots. Default 2. */
  minIndependentRoots: number;
  /** Two values of one quantity disagree only beyond this fraction of the larger (rounding is not disagreement). Default 0.05. */
  numberDisagreementMinRel: number;
  /** Two claims are about one quantity only when they share at least this many key terms. Default 2. */
  sameQuantityMinSharedTerms: number;
  /** Searches and fetches a contradiction branch may take from the round. Defaults 1 and 2. */
  branchSearches: number;
  branchFetches: number;
}

export const LEDGER_DEFAULTS: LedgerConfig = Object.freeze({ minIndependentRoots: 2, numberDisagreementMinRel: 0.05, sameQuantityMinSharedTerms: 2, branchSearches: 1, branchFetches: 2 });

const LEDGER_NUMBERS = 6;
const LEDGER_ENTITIES = 6;

export type RequiredKind = "primary" | "data" | "academic";

export function requiredKindOf(rule: EvidenceRule): RequiredKind | null {
  return rule === "primary_first" ? "primary" : rule === "data_first" ? "data" : rule === "academic_first" ? "academic" : null;
}

const ACADEMIC_HOST = /(?:^|\.)(?:doi\.org|arxiv\.org|ncbi\.nlm\.nih\.gov|ssrn\.com|nber\.org|jstor\.org|springer\.com|sciencedirect\.com|wiley\.com|nature\.com|plos\.org)$|\.edu$|\.ac\.[a-z]{2}$/i;
const PRIMARY_CLASSES = new Set(["primary_source", "direct_observation"]);

/** Whether a card's source is of the required kind. */
export function cardMeetsKind(c: Pick<EvidenceCard, "publisher" | "originType" | "evidenceClass">, kind: RequiredKind): boolean {
  if (kind === "academic") return ACADEMIC_HOST.test((c.publisher ?? "").toLowerCase());
  if (kind === "data") return c.originType === "official_data" || c.evidenceClass === "primary_source";
  return PRIMARY_CLASSES.has(c.evidenceClass) || c.originType === "official_data";
}

const FORWARD = /\b(will|would|by\s+(?:19|20)\d{2}|next\s+(?:year|quarter|decade)|forecast|outlook|likely)\b/i;
/** A question about the future. Like a contested one, it needs its counter-search before it can be supported. */
export const isForwardLooking = (text: string): boolean => FORWARD.test(text);
export const counterNeeded = (s: Pick<SubQuestion, "contested" | "text">): boolean => s.contested || isForwardLooking(s.text);
/** A default counter-query for a sub-question that has none. */
export const defaultCounterQuery = (text: string): string => `${text} criticism OR risks OR evidence against`.slice(0, 300);

const STOP = new Set(
  ("about above after again against also among been before being between both could does doing during each from further have having here into itself just more most much only " +
    "other over same should some such than that their them then there these they this those through under until very what when where which while will with would your whether how many " +
    "year years said says according report reports reported percent per cent evidence criticism risks current latest").split(" "),
);

/** Lower-case content words (4+ letters, not a stop word, not a number). Used to anchor queries and to spot "the same quantity". */
export function keyTerms(text: string): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ")) {
    if (w.length < 4 || /^\d/.test(w) || STOP.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out;
}

const ENTITY_RX = /\b([A-Z][A-Za-z0-9&'-]*[A-Za-z0-9](?:\s+(?:of|de|du|and|&)?\s*[A-Z][A-Za-z0-9&'-]*[A-Za-z0-9]){0,3})\b/g;
const ENTITY_STOP = new Set(["The", "A", "An", "In", "On", "At", "By", "For", "It", "Its", "This", "That", "These", "Those", "There", "Several", "Some", "Most", "Many", "According", "However", "While", "Both"]);

/** Capitalised names in a claim (people, organisations, places, programmes). Deterministic and crude by design. */
export function entitiesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(ENTITY_RX)) {
    let e = m[1]!.trim();
    const first = e.split(/\s+/)[0]!;
    if (ENTITY_STOP.has(first)) e = e.split(/\s+/).slice(1).join(" ");
    if (e.length < 3 || ENTITY_STOP.has(e) || out.includes(e)) continue;
    if (m.index === 0 && !e.includes(" ") && e === first && !/[A-Z].*[A-Z]|\d/.test(e.slice(1))) continue;
    out.push(e);
  }
  return out;
}

export interface Disagreement {
  kind: "stance" | "number";
  cardIds: [string, string];
  rootsDiffer: boolean;
  values: [number, number] | null;
  unit: string | null;
  /** Shared key terms: what the disputed quantity or claim is about. */
  terms: string[];
  /** The disputed quantity appears in 2+ cards, so a judgment will state it. */
  repeated: boolean;
  entities: string[];
}

const unitKey = (u: string | undefined) => (u ?? "").toLowerCase().replace(/\s+/g, "").replace(/percentage|pct/g, "%");
const isYear = (v: number) => Number.isInteger(v) && v >= 1900 && v <= 2100;

/** Opposite stances from different roots, or two different values of recognisably the same quantity. Conservative: the first clear case, else null. */
export function findDisagreement(cards: readonly EvidenceCard[], cfg: Pick<LedgerConfig, "numberDisagreementMinRel" | "sameQuantityMinSharedTerms"> = LEDGER_DEFAULTS): Disagreement | null {
  const ents = (a: EvidenceCard, b: EvidenceCard) => [...new Set([...entitiesIn(a.claim), ...entitiesIn(b.claim)])].slice(0, 4);
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i]!;
      const b = cards[j]!;
      if (a.lineageRoot === b.lineageRoot) continue;
      const shared = keyTerms(a.claim).filter((t) => keyTerms(b.claim).includes(t));
      if (shared.length < cfg.sameQuantityMinSharedTerms) continue;
      for (const x of a.numbers) {
        for (const y of b.numbers) {
          const u = unitKey(x.unit);
          if (!u || u !== unitKey(y.unit)) continue;
          if (x.asOf && y.asOf && x.asOf !== y.asOf) continue;
          const big = Math.max(Math.abs(x.value), Math.abs(y.value));
          if (big === 0 || Math.abs(x.value - y.value) / big <= cfg.numberDisagreementMinRel) continue;
          if (isYear(x.value) && isYear(y.value)) continue;
          const repeated = cards.filter((c) => c.numbers.some((n) => unitKey(n.unit) === u)).length >= 2;
          return { kind: "number", cardIds: [a.id, b.id], rootsDiffer: true, values: [x.value, y.value], unit: x.unit ?? null, terms: shared.slice(0, 4), repeated, entities: ents(a, b) };
        }
      }
    }
  }
  for (const a of cards.filter((c) => c.stance === "supports")) {
    for (const b of cards.filter((c) => c.stance === "contradicts")) {
      if (a.lineageRoot === b.lineageRoot) continue;
      const shared = keyTerms(a.claim).filter((t) => keyTerms(b.claim).includes(t));
      return { kind: "stance", cardIds: [a.id, b.id], rootsDiffer: true, values: null, unit: null, terms: shared.slice(0, 4), repeated: a.numbers.length > 0 && b.numbers.length > 0, entities: ents(a, b) };
    }
  }
  return null;
}

export type CounterResult = "not_run" | "nothing" | "contradicting" | "qualifying";

export interface LedgerEntry {
  subQuestionId: string;
  round: number;
  independentRoots: number;
  cards: number;
  requiredKind: RequiredKind | null;
  requiredKindMet: boolean;
  counterNeeded: boolean;
  counter: CounterResult;
  disagreement: Disagreement | null;
  search: "succeeded" | "failed" | "none";
  numbers: Array<{ value: number; unit: string | null }>;
  entities: Array<{ name: string; cards: number }>;
  queries: number;
  followups: number;
  branch: boolean;
}

export interface IssuedQuery {
  round: number;
  subQuestionId: string;
  counter: boolean;
  /** The search provider answered (absent: taken as answered). */
  ok?: boolean;
  followup?: boolean;
  branch?: boolean;
}

export interface LedgerInput {
  round: number;
  /** The sub-questions open this round. */
  subQuestions: readonly SubQuestion[];
  /** Every card of the run so far. */
  cards: readonly EvidenceCard[];
  /** Every query issued so far, all rounds. */
  queries: readonly IssuedQuery[];
  /** Source ids found by a counter-search. */
  counterSources: ReadonlySet<string>;
}

/** One round's ledger: one entry per open sub-question. Pure. */
export function computeLedger(i: LedgerInput, cfg: LedgerConfig = LEDGER_DEFAULTS): LedgerEntry[] {
  return i.subQuestions.map((sub): LedgerEntry => {
    const mine = i.cards.filter((c) => c.subQuestionId === sub.id);
    const roots = new Set(mine.filter((c) => c.independence === "independent").map((c) => c.lineageRoot));
    const kind = requiredKindOf(sub.evidenceRule);
    const qs = i.queries.filter((q) => q.subQuestionId === sub.id);
    const thisRound = qs.filter((q) => q.round === i.round);
    const counterRan = qs.some((q) => q.counter && q.ok !== false);
    const fromCounter = mine.filter((c) => i.counterSources.has(c.sourceId));
    const counter: CounterResult = !counterRan ? "not_run" : fromCounter.some((c) => c.stance === "contradicts") ? "contradicting" : fromCounter.some((c) => c.stance === "qualifies") ? "qualifying" : "nothing";
    const entCount = new Map<string, number>();
    for (const c of mine) for (const e of entitiesIn(c.claim)) entCount.set(e, (entCount.get(e) ?? 0) + 1);
    const numbers: LedgerEntry["numbers"] = [];
    for (const c of [...mine].reverse())
      for (const n of c.numbers) if (numbers.length < LEDGER_NUMBERS && !numbers.some((x) => x.value === n.value && x.unit === (n.unit ?? null))) numbers.push({ value: n.value, unit: n.unit ?? null });
    return {
      subQuestionId: sub.id,
      round: i.round,
      independentRoots: roots.size,
      cards: mine.length,
      requiredKind: kind,
      requiredKindMet: kind === null || mine.some((c) => cardMeetsKind(c, kind)),
      counterNeeded: counterNeeded(sub),
      counter,
      disagreement: findDisagreement(mine, cfg),
      search: thisRound.length === 0 ? "none" : thisRound.some((q) => q.ok !== false) ? "succeeded" : "failed",
      numbers,
      entities: [...entCount.entries()]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, LEDGER_ENTITIES)
        .map(([name, cards]) => ({ name, cards })),
      queries: thisRound.length,
      followups: thisRound.filter((q) => q.followup).length,
      branch: thisRound.some((q) => q.branch),
    };
  });
}

export type NotEstablishedReason = "too_few_independent_sources" | "required_source_kind_missing" | "counter_not_run";
export type Sufficiency = { met: true; reason: null } | { met: false; reason: NotEstablishedReason };

/** The bar: enough independent roots, the required kind of source, and the counter-search when one is due. */
export function sufficiency(e: Pick<LedgerEntry, "independentRoots" | "requiredKind" | "requiredKindMet" | "counterNeeded" | "counter">, cfg: Pick<LedgerConfig, "minIndependentRoots"> = LEDGER_DEFAULTS): Sufficiency {
  if (e.independentRoots < cfg.minIndependentRoots) return { met: false, reason: "too_few_independent_sources" };
  if (e.requiredKind !== null && !e.requiredKindMet) return { met: false, reason: "required_source_kind_missing" };
  if (e.counterNeeded && e.counter === "not_run") return { met: false, reason: "counter_not_run" };
  return { met: true, reason: null };
}

export interface BranchTest {
  rootsDiffer: boolean;
  /** Contested, or the disputed quantity repeats. */
  matters: boolean;
  /** A primary-source link to try, or a disagreement query could be built. */
  cheapStep: boolean;
  /** Budget remains after reserving one fetch for each other open sub-question. */
  budget: boolean;
}

/** Investigate a disagreement first only when all four hold. */
export const branchDecision = (t: BranchTest): boolean => t.rootsDiffer && t.matters && t.cheapStep && t.budget;

export function branchTest(
  d: Disagreement,
  o: { contested: boolean; hasLinkCandidate: boolean; disagreementQuery: boolean; searchesLeft: number; fetchesLeft: number; otherOpen: number },
  cfg: Pick<LedgerConfig, "branchSearches" | "branchFetches"> = LEDGER_DEFAULTS,
): BranchTest {
  return {
    rootsDiffer: d.rootsDiffer,
    matters: o.contested || d.repeated,
    cheapStep: o.hasLinkCandidate || o.disagreementQuery,
    budget: o.searchesLeft >= cfg.branchSearches && o.fetchesLeft - o.otherOpen >= cfg.branchFetches,
  };
}
