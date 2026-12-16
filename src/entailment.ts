// Entailment checking. Every cited fact sentence is checked against its source passage (the quote ±300 tokens) by a
// cheap model in batches. This module builds the batches and applies the verdicts; you supply the model call. A flag the
// adjudication leaves undecided downgrades the sentence to analysis (citations kept). A judgment whose every supporting
// fact sentence was taken away loses one band (pass the result to `capJudgments` as `supportLost`). When the check could
// not run, nothing is downgraded. Never upgrades anything.
import type { Sentence } from "./caps.ts";
import type { KeyJudgment } from "./types.ts";

export const SPAN_TOKENS = 300;
const CHARS_PER_TOKEN = 4;
export const BATCH = 12;

/** The passage around a quote's offsets: ±`tokens` tokens of the stored document text. */
export function spanAround(text: string, offsets: { start: number; end: number }, tokens = SPAN_TOKENS): string {
  const pad = tokens * CHARS_PER_TOKEN;
  return text.slice(Math.max(0, offsets.start - pad), Math.min(text.length, offsets.end + pad));
}

export interface EntailmentItem {
  sentenceId: string;
  sentence: string;
  spans: Array<{ cardId: string; span: string }>;
}

/** One item per cited, live fact sentence. `passageOf` returns the card's passage, or null when it cannot be read. */
export async function entailmentItems(sentences: readonly Sentence[], passageOf: (cardId: string) => Promise<string | null>): Promise<EntailmentItem[]> {
  const out: EntailmentItem[] = [];
  for (const s of sentences) {
    if (s.type !== "fact" || s.status === "removed" || s.cites.length === 0) continue;
    const spans: EntailmentItem["spans"] = [];
    for (const id of s.cites) {
      const span = await passageOf(id);
      if (span !== null) spans.push({ cardId: id, span });
    }
    if (spans.length) out.push({ sentenceId: s.id, sentence: s.text, spans });
  }
  return out;
}

export const batches = <T>(items: readonly T[], n = BATCH): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
};

export type EntailmentVerdict = "supported" | "not_supported" | "unclear";

/** `not_supported` verdicts become flags; `unclear` is counted, not flagged. Verdicts for sentences not asked, or repeated, are ignored. */
export function tally(items: readonly EntailmentItem[], verdicts: ReadonlyArray<{ sentenceId: string; verdict: EntailmentVerdict }>): { checked: number; flagged: string[]; unclear: number } {
  const asked = new Set(items.map((i) => i.sentenceId));
  const seen = new Set<string>();
  const flagged: string[] = [];
  let unclear = 0;
  for (const v of verdicts) {
    if (!asked.has(v.sentenceId) || seen.has(v.sentenceId)) continue;
    seen.add(v.sentenceId);
    if (v.verdict === "not_supported") flagged.push(v.sentenceId);
    else if (v.verdict === "unclear") unclear++;
  }
  return { checked: seen.size, flagged, unclear };
}

/** The live fact sentences a judgment rests on. */
export const supportingFacts = (k: Pick<KeyJudgment, "cardIds">, sentences: readonly Sentence[]): string[] =>
  sentences.filter((s) => s.type === "fact" && s.status !== "removed" && s.cites.some((c) => k.cardIds.includes(c))).map((s) => s.id);

export type Adjudication = "keep" | "downgrade" | "remove";

/**
 * Applies flags and adjudications to the sentences. An adjudicated `keep` always beats the flag; a flag left undecided
 * downgrades. Returns the new sentences and the judgments that lost all their factual support. `checked: false` (model
 * unavailable, budget spent) changes nothing.
 */
export function applyEntailment(o: {
  sentences: readonly Sentence[];
  judgments: readonly KeyJudgment[];
  flagged: readonly string[];
  adjudicated?: ReadonlyArray<{ sentenceId: string; action: Adjudication }>;
  checked: boolean;
}): { sentences: Sentence[]; supportLost: Set<string> } {
  if (!o.checked) return { sentences: [...o.sentences], supportLost: new Set() };
  const decided = new Map((o.adjudicated ?? []).map((a) => [a.sentenceId, a.action]));
  const flagged = new Set(o.flagged);
  const sentences = o.sentences.map((s): Sentence => {
    if (s.type !== "fact" || s.status === "removed") return s;
    const a = decided.get(s.id) ?? (flagged.has(s.id) ? "downgrade" : "keep");
    if (a === "remove") return { ...s, status: "removed" };
    if (a === "downgrade") return { ...s, type: "analysis", status: "downgraded" };
    return s;
  });
  const supportLost = new Set<string>();
  for (const k of o.judgments) {
    const before = supportingFacts(k, o.sentences);
    if (before.length > 0 && supportingFacts(k, sentences).length === 0) supportLost.add(k.id);
  }
  return { sentences, supportLost };
}
