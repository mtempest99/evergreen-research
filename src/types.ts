// Core types. Everything here is plain data: no I/O, no model, no clock.

/** How a source relates to the others: only `independent` sources corroborate. */
export type Independence = "independent" | "shared_origin" | "duplicate" | "unknown";

export type OriginType = "original" | "wire" | "press_release" | "aggregator" | "republication" | "official_data" | "unknown";

export type EvidenceClass =
  | "direct_observation"
  | "primary_source"
  | "independent_corroboration"
  | "secondary_report"
  | "repetition"
  | "speculation"
  | "unsupported_assertion";

/** What a card says about its sub-question. */
export type Stance = "supports" | "contradicts" | "qualifies" | "context";

/** How quickly the answer to a sub-question goes out of date. */
export type TimeSensitivity = "live" | "current" | "recent" | "timeless";

/** The kind of source a sub-question must find before it can be called supported. */
export type EvidenceRule = "any" | "primary_first" | "data_first" | "academic_first";

export interface SubQuestion {
  id: string;
  text: string;
  /** People genuinely disagree about it: it is not supported until a counter-search has run. */
  contested: boolean;
  evidenceRule: EvidenceRule;
  timeSensitivity: TimeSensitivity;
  /** The search for the other side (e.g. "<topic> criticism OR risks OR evidence against"). */
  counterQuery?: string | null;
}

export interface CardNumber {
  value: number;
  unit?: string;
  /** The date the number refers to, when the source gives one. Two dates of a series are not a disagreement. */
  asOf?: string;
}

/** One claim extracted from one source, with where the source came from. The claim is untrusted text. */
export interface EvidenceCard {
  id: string;
  subQuestionId: string;
  /** The source document's id (several cards can share one). */
  sourceId: string;
  /** Lineage root from `collapseLineages`: cards with one root are one story, however many sites carry it. */
  lineageRoot: string;
  independence: Independence;
  originType: OriginType;
  evidenceClass: EvidenceClass;
  /** Publisher host, e.g. "arxiv.org". */
  publisher: string | null;
  /** Epoch ms. */
  publishedAt: number | null;
  /** Date the claim refers to, when the source gives one (ISO). */
  asOf?: string;
  stance: Stance;
  claim: string;
  numbers: readonly CardNumber[];
}

export type ConfidenceBand = "low" | "medium" | "medium_high" | "high";

/** Ordered low → high. */
export const BAND_RANK: Readonly<Record<ConfidenceBand, number>> = { low: 0, medium: 1, medium_high: 2, high: 3 };
export const BANDS: readonly ConfidenceBand[] = ["low", "medium", "medium_high", "high"];
export const lowerBand = (a: ConfidenceBand, b: ConfidenceBand): ConfidenceBand => (BAND_RANK[a] <= BAND_RANK[b] ? a : b);

export type ConfidenceBasis =
  | "thin_evidence"
  | "inconsistent_sources"
  | "indirect_evidence"
  | "single_lineage"
  | "first_party_only"
  | "timing_uncertain"
  | "strong_independent_support";

/** Words of estimative probability, for judgments about the future. */
export type LikelihoodTerm = "almost_no_chance" | "very_unlikely" | "unlikely" | "roughly_even_chance" | "likely" | "very_likely" | "almost_certain";

/** How fast a conclusion goes stale. */
export type Volatility = "fixed" | "slow" | "medium" | "fast" | "live";

export type FreshnessState = "fresh" | "ageing" | "stale" | "dormant";

/** A conclusion the research reached, and what it rests on. */
export interface KeyJudgment {
  id: string;
  text: string;
  band: ConfidenceBand | null;
  basis: readonly ConfidenceBasis[];
  cardIds: readonly string[];
  /** Competing explanations the judgment itself lists. */
  alternatives?: readonly string[];
  likelihood?: LikelihoodTerm | null;
  volatility: Volatility;
  /** 1 (minor) to 5 (critical). */
  importance: number;
  /** A decision someone made rests on it. */
  decisionLinked: boolean;
  /** Caps applied by `applyCaps`, for the record. */
  capsApplied?: readonly CapCode[];
}

export type CapCode = "timing" | "single_lineage" | "no_primary_source" | "unrepresented_conflict" | "support_lost";

/** How a judgment changed between two looks. */
export type JudgmentDelta = "strengthened" | "weakened" | "revised" | "reversed" | "scope_changed";

/** What happened to an earlier finding when it was checked again. */
export type FindingOutcome = "unchanged" | "strengthened" | "weakened" | "contradicted" | "superseded" | "retired" | "new";
