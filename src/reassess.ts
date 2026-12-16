// Reassessment: when new items arrive (a news alert, a re-fetched page, a person asking "is this still true?"), decide
// cheaply whether a stored conclusion needs another look, then apply a model's verdict under guards.
//   Stage 0  a code join: only conclusions whose cited evidence or cruxes the new items touch (a person's request always passes);
//   Stage 1  a cheap classifier labels each item (you supply it); items with nothing to read are `unclear`;
//   Stage 2  a stronger model reads a code-rendered review card and returns one outcome; `applyVerdict` enforces the guards:
//            single-lineage evidence never revises or reverses, pressure without new information changes nothing, and
//            `strengthened` raises the band by one step at most;
//   Stage 2b a guarded revision may earn a small corroboration probe (two searches), rate-limited.
import { guardDelta } from "./delta.ts";
import { BANDS, type ConfidenceBand, type JudgmentDelta } from "./types.ts";

export type Trigger = "request" | "mandatory" | "autonomous" | "backstop";
export const PER_JOB = 3;

export interface Item {
  id: string;
  title: string | null;
  snippet: string | null;
  publisher: string | null;
  observedAt: number | null;
  recordedAt: number;
  independence: string | null;
  lineageRoot: string | null;
  /** The conclusion already cites it (it was corrected or withdrawn). */
  cited: boolean;
}

export interface Conclusion {
  id: string;
  text: string;
  band: ConfidenceBand | null;
  /** Or a likelihood term in words. */
  term: string | null;
  /** What the conclusion turns on. */
  cruxes: readonly string[];
  /** Observable events that would change it. */
  signposts: ReadonlyArray<{ id: string; text: string }>;
  importance: number;
  decisionLinked: boolean;
  lastLookAt: number;
  items: readonly Item[];
}

/** Stage 0: which conclusions the new items bear on. A person's request always reassesses; at most `PER_JOB` per job. */
export function stage0(conclusions: readonly Conclusion[], trigger: Trigger, perJob = PER_JOB): Conclusion[] {
  return conclusions
    .filter((k) => {
      if (trigger === "request") return true;
      if (k.items.some((i) => i.cited)) return true;
      const words = [...k.cruxes, ...k.signposts.map((s) => s.text)].flatMap((t) => t.toLowerCase().split(/\W+/).filter((w) => w.length > 4));
      return k.items.some((i) => words.some((w) => `${i.title ?? ""} ${i.snippet ?? ""}`.toLowerCase().includes(w)));
    })
    .slice(0, perJob);
}

/** Stage 1 rule before the classifier: an item with nothing to read is `unclear`. */
export const stage1Rule = (i: Item): "unclear" | null => (!i.title && !i.snippet ? "unclear" : null);

export interface LabelledItem extends Item {
  /** The classifier's label, e.g. "consistent", "irrelevant", "contradicts", "new_information". */
  label: string;
}

export const isRelevant = (label: string): boolean => !(label === "irrelevant" || label === "consistent");

const ymd = (t: number | null) => (t === null ? "undated" : new Date(t).toISOString().slice(0, 10));

/** The review card for Stage 2: the prior conclusion verbatim and dated, then the evidence in date order with labels. */
export function renderReviewCard(k: Conclusion, items: readonly LabelledItem[]): string {
  const lines = [`PRIOR (recorded ${ymd(k.lastLookAt)}, importance ${k.importance}, ${k.band ?? k.term ?? "unrated"}): ${k.text}`];
  if (k.signposts.length) lines.push(`SIGNPOSTS: ${k.signposts.map((s) => `${s.id} ${s.text}`).join("; ")}`);
  lines.push("EVIDENCE (chronological):");
  for (const i of [...items].sort((a, b) => (a.observedAt ?? a.recordedAt) - (b.observedAt ?? b.recordedAt))) {
    lines.push(`- ${ymd(i.observedAt ?? i.recordedAt)} [${i.label}] ${i.title ?? "(untitled)"}${i.publisher ? ` — ${i.publisher}` : ""} (independence: ${i.independence ?? "unknown"})`);
  }
  lines.push("Return exactly one outcome. The newest evidence does not automatically win; disagreement without new information is not evidence.");
  return lines.join("\n");
}

export type Outcome = "no_material_change" | "noted" | "strengthened" | "weakened" | "revised" | "reversed" | "needs_research";

/** What the Stage 2 model returns (validate it with your schema library of choice). */
export interface Verdict {
  outcome: Outcome;
  /** Replacement text, required for `revised` and `reversed`. */
  text: string | null;
  band: ConfidenceBand | null;
  reason: string;
}

export interface Applied {
  outcome: Outcome;
  delta: JudgmentDelta | null;
  text: string | null;
  band: ConfidenceBand | null;
  /** The single-lineage guard blocked a revision: eligible for a corroboration probe. */
  guarded: boolean;
  reason: string;
}

const DELTA_OF: Partial<Record<Outcome, JudgmentDelta>> = { strengthened: "strengthened", weakened: "weakened", revised: "revised", reversed: "reversed" };
const rank = (b: ConfidenceBand) => BANDS.indexOf(b);

/** Applies a Stage 2 verdict under the guards. Never invents a new version for an unchanged outcome. */
export function applyVerdict(k: Conclusion, v: Verdict, items: readonly LabelledItem[], trigger: Trigger): Applied {
  const relevant = items.filter((i) => isRelevant(i.label));
  if (relevant.length === 0 && (trigger === "request" || v.outcome === "revised" || v.outcome === "reversed")) {
    return { outcome: "no_material_change", delta: null, text: null, band: k.band, guarded: false, reason: "disagreement or request without new information" };
  }
  const roots = new Set(relevant.filter((i) => i.independence === "independent").map((i) => i.lineageRoot ?? i.id)).size;
  const g = guardDelta({ delta: DELTA_OF[v.outcome] ?? null, independentRoots: roots });
  if (g.guarded) {
    return { outcome: "weakened", delta: "weakened", text: null, band: k.band ? BANDS[Math.max(0, rank(k.band) - 1)]! : null, guarded: true, reason: "single-lineage evidence cannot revise or reverse" };
  }
  if ((v.outcome === "revised" || v.outcome === "reversed") && !v.text) {
    return { outcome: "needs_research", delta: null, text: null, band: k.band, guarded: false, reason: "a revision without replacement text needs research" };
  }
  let band = v.band ?? k.band;
  if (band && k.band && v.outcome === "strengthened" && rank(band) > rank(k.band) + 1) band = BANDS[rank(k.band) + 1]!;
  return { outcome: v.outcome, delta: g.delta, text: v.text, band, guarded: false, reason: v.reason };
}

export interface ProbeLimits {
  usedToday: number;
  usedThisMonth: number;
  perDay?: number;
  perMonth?: number;
}

export const probeAllowed = (l: ProbeLimits): boolean => l.usedToday < (l.perDay ?? 1) && l.usedThisMonth < (l.perMonth ?? 4);

/**
 * At most two corroboration searches from the conclusion's crux and first signpost. Pass `scrub` to strip anything private
 * before a query leaves your system (return null to drop it).
 */
export function probeQueries(k: Pick<Conclusion, "cruxes" | "signposts" | "text">, scrub: (q: string) => string | null = (q) => q): string[] {
  const seeds = [`${k.cruxes[0] ?? k.text} evidence`, `${k.signposts[0]?.text ?? ""} ${k.cruxes[0] ?? ""}`.trim()];
  const out: string[] = [];
  for (const s of seeds) {
    const q = s ? scrub(s) : null;
    if (q && !out.includes(q)) out.push(q);
  }
  return out.slice(0, 2);
}
