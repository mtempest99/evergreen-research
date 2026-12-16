// Read-time freshness. Computed every time a conclusion is read, never stored: the age since someone last looked,
// against the conclusion's volatility. Low-importance conclusions nobody has engaged with for 180 days go `dormant`
// (stop paying to keep them fresh). A code-rendered header travels with every recalled conclusion, and a post-check
// stops a model from saying "currently" about something it last checked months ago. Pure.
import type { FreshnessState, Volatility } from "./types.ts";

const DAY = 86_400_000;
const MONTH = 30 * DAY;

/** Fresh until / ageing until, in ms. null: always fresh (`fixed`) or no ageing band (`live`). */
export const THRESHOLDS: Readonly<Record<Volatility, { fresh: number | null; ageing: number | null }>> = Object.freeze({
  fixed: { fresh: null, ageing: null },
  slow: { fresh: 12 * MONTH, ageing: 24 * MONTH },
  medium: { fresh: 3 * MONTH, ageing: 6 * MONTH },
  fast: { fresh: 14 * DAY, ageing: 42 * DAY },
  live: { fresh: DAY, ageing: null },
});

export const DORMANT_AFTER_MS = 180 * DAY;

export interface FreshnessInput {
  volatility: Volatility;
  /** When it was last reviewed, or recorded if never reviewed. Epoch ms. */
  lastLookAt: number;
  now: number;
  /** 1–5. */
  importance: number;
  decisionLinked: boolean;
  /** The last time a person asked about it, reviewed it or used it. */
  lastEngagementAt?: number | null;
}

export function freshnessState(i: FreshnessInput): FreshnessState {
  if (i.importance <= 3 && !i.decisionLinked && i.volatility !== "fixed") {
    const engaged = Math.max(i.lastEngagementAt ?? 0, i.lastLookAt);
    if (i.now - engaged >= DORMANT_AFTER_MS) return "dormant";
  }
  const t = THRESHOLDS[i.volatility];
  if (t.fresh === null) return "fresh";
  const age = Math.max(0, i.now - i.lastLookAt);
  if (age <= t.fresh) return "fresh";
  if (t.ageing === null || age > t.ageing) return "stale";
  return "ageing";
}

/** Age as a multiple of the stale threshold. Beyond 2, a delta pass suggests a full re-run. */
export function staleMultiple(volatility: Volatility, lastLookAt: number, now: number): number {
  const t = THRESHOLDS[volatility];
  const limit = t.ageing ?? t.fresh;
  if (limit === null) return 0;
  return Math.max(0, now - lastLookAt) / limit;
}

/** When the conclusion is due for another look; null for `fixed`. Use it to schedule refreshes. */
export function nextLookAt(volatility: Volatility, lastLookAt: number): number | null {
  const fresh = THRESHOLDS[volatility].fresh;
  return fresh === null ? null : lastLookAt + fresh;
}

const monthYear = (t: number, locale: string) => new Date(t).toLocaleString(locale, { month: "long", year: "numeric", timeZone: "UTC" });
const day = (t: number, tz: string, locale: string) => new Date(t).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric", timeZone: tz });

export type CheckScope = "memory_only" | "delta" | "full";
const SCOPE_WORDS: Readonly<Record<CheckScope, string>> = { memory_only: "from what I already knew", delta: "against newer sources", full: "with a full research pass" };
const STATE_WORDS: Readonly<Record<FreshnessState, string>> = { fresh: "still fresh", ageing: "getting old", stale: "stale", dormant: "dormant" };

export interface HeaderInput extends FreshnessInput {
  /** When the conclusion was formed. */
  formedAt: number;
  /** How confident it was, in words ("likely", "high confidence"). */
  confidence: string;
  scope: CheckScope;
  /** IANA zone for the "last looked" day. Default UTC. */
  tz?: string;
  locale?: string;
}

/**
 * The short header carried with every recalled conclusion, rendered by code so the model cannot drop it:
 * "In March 2026 I concluded this (likely); I last looked on 2 June 2026, against newer sources. It is getting old."
 */
export function renderHeader(i: HeaderInput): string {
  const loc = i.locale ?? "en-GB";
  return `In ${monthYear(i.formedAt, loc)} I concluded this (${i.confidence}); I last looked on ${day(i.lastLookAt, i.tz ?? "UTC", loc)}, ${SCOPE_WORDS[i.scope]}. It is ${STATE_WORDS[freshnessState(i)]}.`;
}

const PRESENT_TENSE = /\b(?:currently|at present|right now|as of now|today)\b/i;

/** Post-check on a reply about a conclusion: present-tense framing is banned unless it is fresh. Returns the offending phrase, or null. */
export function presentTenseViolation(text: string, state: FreshnessState): string | null {
  if (state === "fresh") return null;
  return PRESENT_TENSE.exec(text)?.[0] ?? null;
}

/** The code-side correction: rewrite present-tense framing to a dated one. */
export function dateTheFraming(text: string, formedAt: number, locale = "en-GB"): string {
  const as = `as of ${monthYear(formedAt, locale)}`;
  return text.replace(/\bcurrently\b/gi, as).replace(/\b(?:at present|right now|as of now)\b/gi, as);
}
