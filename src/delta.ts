// Delta updates: re-checking what you already concluded instead of researching from scratch. Search only the window since
// the last look; every earlier finding must come back with an outcome (never silently "unchanged"); and one story, however
// many sites carry it, can never revise or reverse a conclusion. A delta pass SUGGESTS a full re-run (it never starts one)
// when a conclusion is stale beyond twice its threshold, more than half its evidence changed, or a decision-linked
// conclusion reversed.
import { staleMultiple } from "./freshness.ts";
import type { FindingOutcome, JudgmentDelta, KeyJudgment, Volatility } from "./types.ts";

const DAY = 86_400_000;

/** A time-bounded search value (`tbs`, as Google and Firecrawl search accept) covering the window since `from`. */
export function tbsFor(from: number, now: number): "qdr:d" | "qdr:w" | "qdr:m" | "qdr:y" {
  const age = now - from;
  return age <= DAY ? "qdr:d" : age <= 7 * DAY ? "qdr:w" : age <= 31 * DAY ? "qdr:m" : "qdr:y";
}

export interface PriorFinding {
  id: string;
  text: string;
  cardIds: readonly string[];
}

export interface ProposedOutcome {
  priorId: string;
  outcome: FindingOutcome;
  /** New cards the outcome rests on. */
  cites: readonly string[];
}

/** Outcomes that claim something changed must cite new evidence. */
export const OUTCOMES_NEEDING_CITES: ReadonlySet<FindingOutcome> = new Set(["strengthened", "weakened", "contradicted", "superseded"]);

/**
 * Validates a model's proposed outcomes. Every prior finding must have one: missing ones are reported, never defaulted to
 * `unchanged`. A change without a citation to a new card is invalid. Unknown cites are dropped.
 */
export function validateOutcomes(prior: readonly PriorFinding[], proposed: readonly ProposedOutcome[], newCardIds: ReadonlySet<string>): { outcomes: ProposedOutcome[]; missing: string[]; invalid: string[] } {
  const by = new Map(proposed.map((p) => [p.priorId, p]));
  const outcomes: ProposedOutcome[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const f of prior) {
    const p = by.get(f.id);
    if (!p) {
      missing.push(f.id);
      continue;
    }
    const cites = p.cites.filter((c) => newCardIds.has(c));
    if (OUTCOMES_NEEDING_CITES.has(p.outcome) && cites.length === 0) {
      invalid.push(f.id);
      continue;
    }
    outcomes.push({ priorId: f.id, outcome: p.outcome, cites });
  }
  return { outcomes, missing, invalid };
}

/** Attaches each outcome to the new finding it concerns, by a card both cite (never by position). One outcome per finding. */
export function attachOutcomes<F extends { cardIds: readonly string[] }>(findings: readonly F[], outcomes: readonly ProposedOutcome[]): Array<F & { outcome: FindingOutcome | null; priorId: string | null }> {
  const out = findings.map((f) => ({ ...f, outcome: null as FindingOutcome | null, priorId: null as string | null }));
  const taken = new Set<number>();
  for (const o of outcomes) {
    if (o.outcome === "retired" || o.outcome === "new") continue;
    const n = out.findIndex((f, k) => !taken.has(k) && f.cardIds.some((c) => o.cites.includes(c)));
    if (n < 0) continue;
    taken.add(n);
    out[n] = { ...out[n]!, outcome: o.outcome, priorId: o.priorId };
  }
  return out;
}

export interface GuardInput {
  delta: JudgmentDelta | null;
  independentRoots: number;
  /** The one exception: a first-party primary source about its own issuer (a company's own filing about itself). */
  firstPartyPrimary?: boolean;
}

/**
 * The single-lineage guard: `revised` and `reversed` need ≥2 independent roots (or a first-party primary source);
 * otherwise the change is capped at `weakened`. Code, not prompt.
 */
export function guardDelta(i: GuardInput): { delta: JudgmentDelta | null; guarded: boolean } {
  if (i.delta !== "revised" && i.delta !== "reversed") return { delta: i.delta, guarded: false };
  if (i.independentRoots >= 2 || i.firstPartyPrimary) return { delta: i.delta, guarded: false };
  return { delta: "weakened", guarded: true };
}

/** A revision or reversal of an important or decision-linked conclusion goes to review before it is saved. */
export const needsReview = (k: Pick<KeyJudgment, "importance" | "decisionLinked">, delta: JudgmentDelta | null): boolean =>
  (delta === "revised" || delta === "reversed") && (k.importance >= 5 || k.decisionLinked);

export interface EscalationInput {
  judgments: ReadonlyArray<{ volatility: Volatility; lastLookAt: number; decisionLinked: boolean; delta: JudgmentDelta | null; supporting: number; changedOrInvalidated: number }>;
  now: number;
}

export type EscalationReason = "stale_beyond_twice_threshold" | "over_half_evidence_changed" | "decision_linked_reversed";

/** Whether to suggest a full re-run. Only suggests: nothing here starts one. */
export function escalation(i: EscalationInput): { suggestFullRerun: boolean; reasons: EscalationReason[] } {
  const reasons = new Set<EscalationReason>();
  for (const k of i.judgments) {
    if (staleMultiple(k.volatility, k.lastLookAt, i.now) > 2) reasons.add("stale_beyond_twice_threshold");
    if (k.supporting > 0 && k.changedOrInvalidated / k.supporting > 0.5) reasons.add("over_half_evidence_changed");
    if (k.decisionLinked && k.delta === "reversed") reasons.add("decision_linked_reversed");
  }
  return { suggestFullRerun: reasons.size > 0, reasons: [...reasons] };
}

/** A re-fetched page changed (content hashes differ). Unknown hashes are not a change. */
export const contentChanged = (priorHash: string | null, newHash: string | null): boolean => priorHash !== null && newHash !== null && priorHash !== newHash;
