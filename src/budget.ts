// Budget vectors and the dynamic output ceiling. Money is integer micros of whatever currency you account in
// (1 USD = 1_000_000 micros), so nothing rounds. Pure.

export interface BudgetVector {
  rounds: number;
  searches: number;
  /** Documents read in full. */
  docs: number;
  fetches: number;
  /** Scraper or search-API credits (e.g. Firecrawl). */
  credits: number;
  modelCalls: number;
  micros: number;
  wallMs: number;
}

export type Tier = "focused" | "deep" | "update";

const M = (x: number) => Math.round(x * 1_000_000);
const MIN = 60_000;

/** Starting points. A delta (`update`) pass is a fraction of a full run: that is the economic case for evergreen research. */
export const BUDGETS: Readonly<Record<Tier, BudgetVector>> = Object.freeze({
  focused: { rounds: 2, searches: 10, docs: 16, fetches: 20, credits: 60, modelCalls: 25, micros: M(0.55), wallMs: 10 * MIN },
  deep: { rounds: 3, searches: 40, docs: 60, fetches: 60, credits: 250, modelCalls: 80, micros: M(2.2), wallMs: 30 * MIN },
  update: { rounds: 1, searches: 6, docs: 8, fetches: 8, credits: 25, modelCalls: 12, micros: M(0.3), wallMs: 5 * MIN },
});

export const budgetFor = (tier: Tier): BudgetVector => ({ ...BUDGETS[tier] });

/** A run's effective caps: in delta mode, narrowed to the `update` vector. Never above the run's own. */
export function effectiveCaps(run: BudgetVector, mode: "full" | "delta", update: BudgetVector = BUDGETS.update): BudgetVector {
  if (mode === "full") return { ...run };
  const out = { ...run };
  for (const k of Object.keys(out) as Array<keyof BudgetVector>) out[k] = Math.min(run[k], update[k]);
  return out;
}

/** What remains of a budget after what was spent; never negative. */
export function remaining(cap: BudgetVector, spent: Partial<BudgetVector>): BudgetVector {
  const out = { ...cap };
  for (const k of Object.keys(out) as Array<keyof BudgetVector>) out[k] = Math.max(0, cap[k] - (spent[k] ?? 0));
  return out;
}

/** Whether another round's spend fits: at least one search, one fetch and one model call, and money above the tail reserve. The round count is the stop rule's `maxRounds`. */
export function roundFits(left: BudgetVector, tailReserveMicros = 0): boolean {
  return left.searches > 0 && left.fetches > 0 && left.modelCalls > 0 && left.micros > tailReserveMicros;
}

export interface CeilingInput {
  remainingMicros: number;
  /** Held back for the quality checks and the final write-up, so a long synthesis never starves them. */
  tailReserveMicros: number;
  /** What the call's input will cost. */
  inputMicros: number;
  outputMicrosPerToken: number;
  /** The step's own maximum, in tokens. */
  stepCeiling: number;
}

/**
 * `max_output_tokens = floor((remaining − tail reserve − input) / output price)`, clamped to the step ceiling.
 * Returns 0 when nothing fits: stop with `cap_budget` instead of starving the checks that follow.
 */
export function dynamicCeiling(i: CeilingInput): number {
  if (i.outputMicrosPerToken <= 0) return i.stepCeiling;
  const room = i.remainingMicros - i.tailReserveMicros - i.inputMicros;
  if (room <= 0) return 0;
  return Math.max(0, Math.min(i.stepCeiling, Math.floor(room / i.outputMicrosPerToken)));
}

/** A synthesis call below this many output tokens is not worth paying for. */
export const MIN_USEFUL_OUTPUT = 1_500;
