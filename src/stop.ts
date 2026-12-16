// The stop rule. Applied after every round to each sub-question; returns whether another round runs. Rules:
//   • a sub-question that meets the sufficiency bar (ledger.ts) closes `supported` and costs nothing in later rounds;
//   • a round that adds fewer than 2 new lineage roots and no new number or claim closes it: `not_established` when it
//     holds cards below the bar, `not_found` when it never found any, `search_failed` when no search was ever answered;
//   • a contradiction gets one more round; seen again, the sub-question is `disputed`;
//   • caps (rounds, budget, time) always stop, and an open sub-question holding cards closes `not_established`;
//   • nothing here re-runs research because a judge disliked the answer. There is no input for that.
import type { NotEstablishedReason } from "./ledger.ts";

export type StopReason = "supported" | "not_established" | "novelty" | "disputed" | "not_found" | "search_failed" | "cap_rounds" | "cap_budget" | "cap_time";

export interface SubQState {
  id: string;
  closed: boolean;
  stopReason: StopReason | null;
  roundsRun: number;
  queries: number;
  roots: string[];
  numbers: string[];
  claims: string[];
  contradictionRound: number | null;
  disputed: boolean;
  cards: number;
  /** At least one search was answered (an empty result counts: the service replied). */
  searchedOk?: boolean;
  /** Why it is not yet supported, from the latest ledger; null when supported or unknown. */
  notEstablishedReason?: NotEstablishedReason | null;
}

export const newSubQ = (id: string): SubQState => ({
  id,
  closed: false,
  stopReason: null,
  roundsRun: 0,
  queries: 0,
  roots: [],
  numbers: [],
  claims: [],
  contradictionRound: null,
  disputed: false,
  cards: 0,
  notEstablishedReason: null,
});

export interface RoundDelta {
  subQuestionId: string;
  /** Lineage roots this round's cards carry. */
  roots: readonly string[];
  /** Number keys (e.g. "42 %") and normalised claims seen this round. */
  numbers: readonly string[];
  claims: readonly string[];
  contradictions: number;
  cards: number;
  queries: number;
  /** Searches the provider answered. Absent: taken as answered. */
  searchesOk?: number;
  /** The ledger's `sufficiency()` after this round. Absent: the novelty rule alone decides. */
  supported?: { met: boolean; reason: NotEstablishedReason | null };
}

export interface RoundCaps {
  round: number;
  maxRounds: number;
  /** Budget left for another round (false stops with `cap_budget`). */
  budgetOk: boolean;
  /** Wall time left for another round (false stops with `cap_time`). */
  timeOk: boolean;
}

export interface StopResult {
  subs: SubQState[];
  continue: boolean;
  reason: StopReason;
  /** Sub-questions still open for the next round. */
  open: string[];
}

const uniq = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];

/** Applies one round's deltas. Pure: returns new states. */
export function applyRound(prev: readonly SubQState[], deltas: readonly RoundDelta[], caps: RoundCaps): StopResult {
  const by = new Map(deltas.map((d) => [d.subQuestionId, d]));
  const subs = prev.map((s0): SubQState => {
    if (s0.closed) return s0;
    const d = by.get(s0.id);
    const s: SubQState = { ...s0, roundsRun: s0.roundsRun + 1, queries: s0.queries + (d?.queries ?? 0), cards: s0.cards + (d?.cards ?? 0) };
    s.searchedOk = s0.searchedOk === true || d?.searchesOk === undefined || d.searchesOk > 0;
    const newRoots = (d?.roots ?? []).filter((r) => !s0.roots.includes(r));
    const newNumbers = (d?.numbers ?? []).filter((n) => !s0.numbers.includes(n));
    const newClaims = (d?.claims ?? []).filter((c) => !s0.claims.includes(c));
    s.roots = uniq(s0.roots, d?.roots ?? []);
    s.numbers = uniq(s0.numbers, d?.numbers ?? []);
    s.claims = uniq(s0.claims, d?.claims ?? []);
    if (d?.supported) s.notEstablishedReason = d.supported.met ? null : d.supported.reason;
    const contradicted = (d?.contradictions ?? 0) > 0;
    if (contradicted && s0.contradictionRound === null) {
      s.contradictionRound = caps.round;
      return s;
    }
    if (contradicted) {
      return { ...s, disputed: true, closed: true, stopReason: "disputed" };
    }
    const nothingNew = newRoots.length < 2 && newNumbers.length === 0 && newClaims.length === 0;
    const empty: StopReason = !s.searchedOk && s.queries > 0 ? "search_failed" : "not_found";
    if (d?.supported) {
      if (d.supported.met) return { ...s, closed: true, stopReason: "supported" };
      if (nothingNew) return { ...s, closed: true, stopReason: s.cards > 0 ? "not_established" : empty };
      return s;
    }
    if (nothingNew) return { ...s, closed: true, stopReason: s.cards > 0 ? "novelty" : empty };
    return s;
  });

  const capReason: StopReason | null = !caps.budgetOk ? "cap_budget" : !caps.timeOk ? "cap_time" : caps.round >= caps.maxRounds ? "cap_rounds" : null;
  if (capReason !== null) {
    const closed = subs.map((s) => (s.closed ? s : { ...s, closed: true, stopReason: capOutcome(s, capReason) }));
    return { subs: closed, continue: false, reason: capReason, open: [] };
  }
  const open = subs.filter((s) => !s.closed).map((s) => s.id);
  if (open.length === 0) return { subs, continue: false, reason: overallReason(subs), open };
  return { subs, continue: true, reason: "novelty", open };
}

/** How an open sub-question closes when a cap ends the run. */
export function capOutcome(s: SubQState, capReason: StopReason): StopReason {
  if (s.disputed) return "disputed";
  if (s.contradictionRound !== null) return capReason;
  if (s.cards > 0 && s.notEstablishedReason) return "not_established";
  return capReason;
}

/** The headline when every sub-question closed: disputed > supported > not established > novelty > not found / search failed. */
function overallReason(subs: readonly SubQState[]): StopReason {
  const empty = (s: SubQState) => s.stopReason === "not_found" || s.stopReason === "search_failed";
  if (subs.some((s) => s.stopReason === "disputed")) return "disputed";
  if (subs.every((s) => s.stopReason === "search_failed")) return "search_failed";
  if (subs.every(empty)) return "not_found";
  if (subs.every((s) => s.stopReason === "supported" || empty(s))) return "supported";
  if (subs.some((s) => s.stopReason === "not_established")) return "not_established";
  return subs.some((s) => s.stopReason === "novelty") ? "novelty" : (subs[0]?.stopReason ?? "novelty");
}

/** Sub-questions that were searched and found nothing: report them as "searched, not found", never silently drop them. */
export const notFound = (subs: readonly SubQState[]): string[] => subs.filter((s) => s.stopReason === "not_found").map((s) => s.id);
