// Follow-up queries. After a round, the model may PROPOSE searches; code accepts each only if it is anchored to its
// sub-question (shares a key term), contains no URL, survives your privacy scrub, and is not a near-duplicate of a query
// already issued. Code also builds the queries that need no model: the disagreement query (both numbers, the entity, aimed
// at the common primary source) and source-kind queries when the required kind of source is missing.
import { keyTerms, type LedgerEntry, type RequiredKind } from "./ledger.ts";
import type { SubQuestion } from "./types.ts";

/** Source-shaped terms appended to a query when the required kind of source is missing. */
export const SOURCE_KIND_TERMS: Readonly<Record<RequiredKind, readonly string[]>> = Object.freeze({
  primary: ["official report", "press release"],
  data: ["official statistics", "data table"],
  academic: ["study", "paper pdf"],
});

/** Near-duplicate key: content words, lower-cased, de-duplicated and sorted. Word order and filler never make a new query. */
export function normQuery(q: string): string {
  const words = q.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length >= 2 && !["or", "and", "the", "of", "in", "on", "for", "to", "a", "an"].includes(w));
  return [...new Set(words)].sort().join(" ");
}

const URLISH = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|org|net|gov|edu|io|co|ca|uk|int|info|biz|eu|de|fr)\b/i;

export type DropReason = "unanchored" | "duplicate" | "url" | "privacy" | "unknown_sub" | "over_cap";

/** Your privacy filter: return the query to send, or null to drop it. Default: unchanged. */
export type Scrub = (query: string) => string | null;

/** One proposed query against the rules: the cleaned text, or why it was dropped. */
export function validateQuery(text: string, sub: Pick<SubQuestion, "text"> | undefined, issued: ReadonlySet<string>, scrub: Scrub = (q) => q): { ok: true; text: string } | { ok: false; reason: DropReason } {
  if (!sub) return { ok: false, reason: "unknown_sub" };
  const t = text.replace(/\s+/g, " ").trim().slice(0, 200);
  if (URLISH.test(t)) return { ok: false, reason: "url" };
  const pub = scrub(t);
  if (!pub) return { ok: false, reason: "privacy" };
  const anchors = keyTerms(sub.text);
  if (!keyTerms(pub).some((w) => anchors.includes(w))) return { ok: false, reason: "unanchored" };
  if (issued.has(normQuery(pub))) return { ok: false, reason: "duplicate" };
  return { ok: true, text: pub };
}

export interface FollowupQuery {
  subQuestionId: string;
  text: string;
  source: "model" | "disagreement" | "kind" | "counter";
}

/** Accepts model proposals for sub-questions still below the bar, up to `slots`. Every drop is reported with its reason. */
export function acceptProposals(
  proposals: ReadonlyArray<{ subQuestionId: string; query: string }>,
  o: { subQuestions: readonly SubQuestion[]; open: readonly string[]; issued: ReadonlySet<string>; slots: number; scrub?: Scrub },
): { accepted: FollowupQuery[]; dropped: Array<{ subQuestionId: string; reason: DropReason }> } {
  const issued = new Set(o.issued);
  const accepted: FollowupQuery[] = [];
  const dropped: Array<{ subQuestionId: string; reason: DropReason }> = [];
  for (const p of proposals) {
    const sub = o.open.includes(p.subQuestionId) ? o.subQuestions.find((s) => s.id === p.subQuestionId) : undefined;
    if (accepted.length >= o.slots) {
      dropped.push({ subQuestionId: p.subQuestionId, reason: "over_cap" });
      continue;
    }
    const v = validateQuery(p.query, sub, issued, o.scrub);
    if (!v.ok) {
      dropped.push({ subQuestionId: p.subQuestionId, reason: v.reason });
      continue;
    }
    issued.add(normQuery(v.text));
    accepted.push({ subQuestionId: p.subQuestionId, text: v.text, source: "model" });
  }
  return { accepted, dropped };
}

const clean = (s: string) => s.replace(/[^\p{L}\p{N}%$€£.\s-]+/gu, " ").replace(/\s+/g, " ").trim();
const anchorOf = (s: Pick<SubQuestion, "text">, n = 3) => keyTerms(s.text).slice(0, n).join(" ");

/** The disagreement query: the entity, what is disputed, and both values, anchored to the sub-question. Null when no disagreement. */
export function disagreementQuery(sub: Pick<SubQuestion, "text">, e: Pick<LedgerEntry, "disagreement">): string | null {
  const d = e.disagreement;
  if (!d) return null;
  const terms = d.terms.length ? d.terms.join(" ") : anchorOf(sub);
  const anchor = keyTerms(terms).some((w) => keyTerms(sub.text).includes(w)) ? "" : anchorOf(sub, 2);
  const body = d.kind === "number" && d.values ? `${d.values[0]} ${d.values[1]} ${d.unit ? clean(d.unit.replace(/\//g, " per ")) : ""}` : "disputed";
  const seen = new Set<string>();
  const q = clean(`${d.entities[0] ?? ""} ${terms} ${anchor} ${body}`)
    .split(" ")
    .filter((w) => {
      const k = w.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .join(" ");
  return q.length >= 3 ? q : null;
}

/** When the required kind of source is still missing: the sub-question's anchor plus source-shaped terms. */
export function sourceKindQuery(sub: Pick<SubQuestion, "text">, kind: RequiredKind): string {
  return clean(`${anchorOf(sub, 4)} ${SOURCE_KIND_TERMS[kind][0]}`);
}
