// Confidence caps. A model writes the judgment and proposes a confidence band; code then checks it against the evidence
// and can only ever LOWER it. Caps never raise and are never loosened because they fire often: frequent firing is the
// honest finding of thin, undated or single-source evidence.
//   timing          evidence older than the question's time sensitivity allows → at most `medium`
//   single_lineage  `high` needs ≥2 independent lineage roots → else at most `medium_high`
//   no_primary_source `high` also needs a primary source among those roots → else at most `medium_high`
//   unrepresented_conflict independent contradicting evidence the write-up ignores → one band lower
//   support_lost    every fact sentence the judgment rests on failed the entailment check → one band lower
import { BAND_RANK, lowerBand, type CapCode, type ConfidenceBand, type ConfidenceBasis, type EvidenceCard, type KeyJudgment, type TimeSensitivity } from "./types.ts";

const DAY = 86_400_000;
/** How old the newest evidence may be for each time sensitivity; null: any age. */
export const SENSITIVITY_WINDOW_MS: Readonly<Record<TimeSensitivity, number | null>> = { live: 7 * DAY, current: 90 * DAY, recent: 730 * DAY, timeless: null };
const SENS_RANK: Readonly<Record<TimeSensitivity, number>> = { live: 0, current: 1, recent: 2, timeless: 3 };
const PRIMARY_CLASSES = new Set(["primary_source", "direct_observation"]);
/** Section names where a write-up answers the other side. */
export const COUNTER_SECTIONS: ReadonlySet<string> = new Set(["case_against", "competing_explanations"]);

type Cards = ReadonlyMap<string, EvidenceCard>;
const own = (k: Pick<KeyJudgment, "cardIds">, cards: Cards) => k.cardIds.map((id) => cards.get(id)).filter((c): c is EvidenceCard => !!c);

/** The strictest time sensitivity among the sub-questions a judgment's cards answer. */
export function strictestSensitivity(k: Pick<KeyJudgment, "cardIds">, cards: Cards, sens: ReadonlyMap<string, TimeSensitivity>): TimeSensitivity {
  let best: TimeSensitivity = "timeless";
  for (const c of own(k, cards)) {
    const t = sens.get(c.subQuestionId);
    if (t && SENS_RANK[t] < SENS_RANK[best]) best = t;
  }
  return best;
}

/** Newest dated evidence behind a judgment (publication date, else the card's as-of date). */
export function newestEvidenceAt(k: Pick<KeyJudgment, "cardIds">, cards: Cards): number | null {
  let newest: number | null = null;
  for (const c of own(k, cards)) {
    const t = c.publishedAt ?? (c.asOf && Number.isFinite(Date.parse(c.asOf)) ? Date.parse(c.asOf) : null);
    if (t !== null && (newest === null || t > newest)) newest = t;
  }
  return newest;
}

/** Distinct independent lineage roots behind a judgment. `unknown`, `shared_origin` and `duplicate` never count. */
export function independentRoots(k: Pick<KeyJudgment, "cardIds">, cards: Cards): number {
  return new Set(own(k, cards).filter((c) => c.independence === "independent").map((c) => c.lineageRoot)).size;
}

export const primaryAmongRoots = (k: Pick<KeyJudgment, "cardIds">, cards: Cards): boolean => own(k, cards).some((c) => c.independence === "independent" && PRIMARY_CLASSES.has(c.evidenceClass));

export interface Sentence {
  id: string;
  type: "fact" | "analysis" | "judgment";
  text: string;
  cites: readonly string[];
  /** Section of the write-up, e.g. "bottom_line", "case_against". */
  section: string;
  status: "kept" | "downgraded" | "removed";
}

const HEDGED = new Set(["roughly_even_chance"]);

/**
 * A judgment has an unrepresented conflict when its sub-questions carry an independent `contradicts` card from a root its
 * own support does not share (or the ledger saw a disagreement there), and none of these holds: a conflicting card is
 * among its own cards or cited in a counter section, it lists alternatives, it is stated at even odds, or its basis
 * already says `inconsistent_sources`. Returns the conflicting card ids (null: a ledger-only disagreement).
 */
export function unrepresentedConflicts(i: { judgments: readonly KeyJudgment[]; cards: Cards; sentences?: readonly Sentence[]; disagreementIn?: ReadonlySet<string> }): Array<{ judgmentId: string; cardId: string | null }> {
  const counterCites = new Set((i.sentences ?? []).filter((s) => s.status !== "removed" && COUNTER_SECTIONS.has(s.section)).flatMap((s) => s.cites));
  const out: Array<{ judgmentId: string; cardId: string | null }> = [];
  for (const k of i.judgments) {
    const mine = own(k, i.cards);
    const sqs = new Set(mine.map((c) => c.subQuestionId));
    const supportRoots = new Set(mine.filter((c) => c.stance !== "contradicts").map((c) => c.lineageRoot));
    const onSqs = [...i.cards.values()].filter((c) => sqs.has(c.subQuestionId));
    const conflicting = onSqs.filter((c) => c.stance === "contradicts" && c.independence === "independent" && !supportRoots.has(c.lineageRoot));
    const ledger = [...sqs].some((q) => i.disagreementIn?.has(q));
    if (conflicting.length === 0 && !ledger) continue;
    if ((k.alternatives?.length ?? 0) > 0 || (k.likelihood && HEDGED.has(k.likelihood)) || k.basis.includes("inconsistent_sources")) continue;
    if (conflicting.some((c) => k.cardIds.includes(c.id) || counterCites.has(c.id))) continue;
    if (conflicting.length === 0) {
      if (onSqs.some((c) => (c.stance === "contradicts" || c.stance === "qualifies") && (counterCites.has(c.id) || k.cardIds.includes(c.id)))) continue;
      out.push({ judgmentId: k.id, cardId: null });
      continue;
    }
    for (const c of conflicting) out.push({ judgmentId: k.id, cardId: c.id });
  }
  return out;
}

/** One band lower, never below `low`. */
export const oneBandLower = (b: ConfidenceBand): ConfidenceBand => (["low", "low", "medium", "medium_high"] as const)[BAND_RANK[b]]!;

export interface CapInput {
  judgments: readonly KeyJudgment[];
  cards: Cards;
  /** Time sensitivity of each sub-question. */
  sensitivity: ReadonlyMap<string, TimeSensitivity>;
  now: number;
  sentences?: readonly Sentence[];
  /** Sub-questions where the round ledger saw a disagreement. */
  disagreementIn?: ReadonlySet<string>;
  /** Judgments whose every supporting fact sentence failed the entailment check (`entailmentSupportLost`). */
  supportLost?: ReadonlySet<string>;
}

export interface CapFinding {
  judgmentId: string;
  cap: CapCode;
  cardId?: string;
}

/** What would be capped, and why. Pure. */
export function findCaps(i: CapInput): CapFinding[] {
  const out: CapFinding[] = [];
  for (const k of i.judgments) {
    const window = SENSITIVITY_WINDOW_MS[strictestSensitivity(k, i.cards, i.sensitivity)];
    if (window !== null) {
      const newest = newestEvidenceAt(k, i.cards);
      if (newest === null || i.now - newest > window) out.push({ judgmentId: k.id, cap: "timing" });
    }
    if (k.band === "high") {
      if (independentRoots(k, i.cards) < 2) out.push({ judgmentId: k.id, cap: "single_lineage" });
      else if (!primaryAmongRoots(k, i.cards)) out.push({ judgmentId: k.id, cap: "no_primary_source" });
    }
    if (i.supportLost?.has(k.id)) out.push({ judgmentId: k.id, cap: "support_lost" });
  }
  for (const c of unrepresentedConflicts(i)) out.push({ judgmentId: c.judgmentId, cap: "unrepresented_conflict", ...(c.cardId ? { cardId: c.cardId } : {}) });
  return out;
}

const BASIS_OF: Readonly<Record<CapCode, ConfidenceBasis>> = {
  timing: "timing_uncertain",
  single_lineage: "single_lineage",
  no_primary_source: "indirect_evidence",
  unrepresented_conflict: "inconsistent_sources",
  support_lost: "thin_evidence",
};

/** Applies the caps. Each records its own code and an honest basis. Never raises a band. */
export function applyCaps(judgments: readonly KeyJudgment[], findings: readonly CapFinding[]): KeyJudgment[] {
  return judgments.map((k) => {
    const caps = [...new Set(findings.filter((f) => f.judgmentId === k.id).map((f) => f.cap))];
    if (caps.length === 0) return k;
    let band = k.band;
    const basis = new Set(k.basis);
    for (const cap of caps) {
      if (band) {
        if (cap === "timing") band = lowerBand(band, "medium");
        else if (cap === "single_lineage" || cap === "no_primary_source") band = lowerBand(band, "medium_high");
        else band = oneBandLower(band);
      }
      basis.add(BASIS_OF[cap]);
    }
    if (band !== null && k.band !== null && BAND_RANK[band] > BAND_RANK[k.band]) band = k.band;
    return { ...k, band, basis: [...basis].slice(0, 4), capsApplied: [...new Set([...(k.capsApplied ?? []), ...caps])] };
  });
}

/** Convenience: find and apply in one step. */
export const capJudgments = (i: CapInput): { judgments: KeyJudgment[]; findings: CapFinding[] } => {
  const findings = findCaps(i);
  return { judgments: applyCaps(i.judgments, findings), findings };
};
