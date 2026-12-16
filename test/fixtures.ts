// Synthetic fixtures. Every name, figure and address is invented.
import type { EvidenceCard, KeyJudgment, SubQuestion } from "../src/index.ts";

export const DAY = 86_400_000;
export const NOW = Date.UTC(2026, 5, 1);

let n = 0;
export function card(p: Partial<EvidenceCard> = {}): EvidenceCard {
  n++;
  return {
    id: `c${n}`,
    subQuestionId: "q1",
    sourceId: `s${n}`,
    lineageRoot: `root${n}`,
    independence: "independent",
    originType: "original",
    evidenceClass: "independent_corroboration",
    publisher: "example-news.test",
    publishedAt: NOW - 10 * DAY,
    stance: "supports",
    claim: "Harbourline Transit ridership grew last year.",
    numbers: [],
    ...p,
  };
}

export function judgment(p: Partial<KeyJudgment> = {}): KeyJudgment {
  return { id: "k1", text: "Ridership is recovering.", band: "high", basis: [], cardIds: [], volatility: "medium", importance: 3, decisionLinked: false, ...p };
}

export function sub(p: Partial<SubQuestion> = {}): SubQuestion {
  return { id: "q1", text: "How much did Harbourline Transit ridership grow?", contested: false, evidenceRule: "any", timeSensitivity: "current", ...p };
}

/** A paragraph of ~60 words with a seed, so different seeds give different texts. */
export function prose(seed: string, words = 60): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(`${seed}${(i * 7919) % 101}`);
  return out.join(" ");
}
