// Search-result ranking without a domain list. Relevance (shared content words, named entities count triple) decides
// whether a result is read at all; a bounded structural quality adjustment (−3…+3) reorders the relevant ones: document-
// shaped paths (docs, papers, PDFs, filings, methodology), the entity's own domain, and penalties for SEO roundups
// ("7 best…", "I've tested…", "ultimate guide", year-stamped comparisons) and tracking noise. Then diversify: syndicated
// copies are dropped and repeat hosts wait behind new ones. A ranking hint, not an authority score. Pure.

const STOP = new Set(
  ("a an and are as at be been but by can could did do does for from had has have how if in into is it its may might more most no not of on or our over per so such than that the " +
    "their them then there these they this those to under up was we were what when where which while who whom whose why will with within without would you your about after " +
    "against all also any because before being between both during each few further here just like many much must new now only other own same should some still through too very via yet " +
    "state art current latest today recent overview history historical context key main major leading important genuinely actually really changed change changes " +
    "model models system systems data information question questions section article research analysis report reports level levels way ways use used using " +
    "compare comparison comparative vs versus across among whether years year time times").split(/\s+/),
);

export interface Terms {
  words: Set<string>;
  /** Named entities ("Moonshot AI", "European Central Bank"): the strongest relevance signal there is. */
  entities: string[];
}

const stem = (w: string): string => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/** Content words: 3+ characters (or a 2-letter capitalised acronym), stop words and subject-neutral filler removed, crude plural stem. */
export function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9+.-]*[A-Za-z0-9]|[A-Z]{2}/g)) {
    const raw = m[0];
    const w = raw.toLowerCase().replace(/[.-]+$/, "");
    if (/^\d+$/.test(w)) continue;
    if (w.length < 3 && !/^[A-Z]{2}$/.test(raw)) continue;
    if (STOP.has(w)) continue;
    out.add(stem(w));
  }
  return out;
}

/** Terms from a question and the entities it names. */
export function termsOf(question: string, entities: readonly string[] = []): Terms {
  return { words: contentWords(question), entities: [...new Set(entities.map((e) => e.trim()).filter((e) => e.length >= 2))] };
}

/** Relevance: one per shared content word, three per named entity present (whole words). */
export function relevance(text: string, t: Terms): number {
  const have = contentWords(text);
  let n = 0;
  for (const w of t.words) if (have.has(w)) n += 1;
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  for (const e of t.entities) {
    const k = e.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (k && lower.includes(` ${k} `)) n += 3;
  }
  return n;
}

export const QUALITY_MAX = 3;

const PATH_POSITIVE: Array<[RegExp, number]> = [
  [/\/(docs?|documentation|developers?|reference|manual|guides?\/api)(\/|$)/, 1],
  [/\/api(\/|$)/, 0.5],
  [/\/(pricing|prices|rate-?limits)(\/|$|\.)/, 1],
  [/\/(papers?|publications?|preprints?|abs|pdf)\/|\/arxiv\//, 1.5],
  [/\/html\/\d{4}\.\d{4,6}/, 2],
  [/\.pdf$/, 1.5],
  [/\/(research|technical-?reports?|tech-?reports?|whitepapers?|model-?cards?|system-?cards?|methodology|methods|benchmarks?|data-insights|datasets?)(\/|$)/, 1.2],
  [/\/(filings?|archives?|records?|documents?|collections?|primary-sources?|transcripts?)(\/|$)/, 1],
];

const TITLE_NEGATIVE: Array<[RegExp, number]> = [
  [/^\s*(the\s+)?(top\s+)?\d{1,3}\+?\s+(best|top|[a-z-]+\s+(best|top)|[a-z][a-z-]+)\b/i, 1.5],
  [/\b(best|top)\s+\d{1,3}\b|\b(best|top)\s+(open|free|ai|llm)\b/i, 1.5],
  [/\bi['’]?ve\s+(tested|tried|used|compared)\b|\bwe\s+(tested|tried|ranked)\b/i, 1.5],
  [/\b(ultimate|complete|definitive|beginner'?s?)\s+guide\b/i, 1.5],
  [/\bcheat[\s-]?sheets?\b/i, 1.5],
  [/\b(compared|comparison|ranked|rankings?|vs\.?|versus|roundup|alternatives)\b.*\b20\d\d\b|\b20\d\d\b.*\b(compared|comparison|ranked|rankings?|vs\.?|versus|roundup|alternatives)\b/i, 1.5],
  [/\bcalculators?\b|\bcost\s+optimi[sz]ation\b|\bsave\s+(money|costs?)\b|\b\d+\s+(tips|ways|tricks|reasons|things)\b|\btips\b/i, 1],
  [/\b(pricing|prices|costs?)\s+(data|comparison|compared|guide)\b|\bcompare\s+(subscriptions|plans|prices)\b/i, 1],
];

const hostOf = (u: string): string => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};
const alnum = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

function hostNamesEntity(host: string, entities: readonly string[]): boolean {
  const flat = alnum(host);
  const labels = host.split(/[.-]+/);
  for (const e of entities) {
    const joined = alnum(e);
    if (joined.length >= 4 && flat.includes(joined)) return true;
    for (const w of e.toLowerCase().split(/[^a-z0-9]+/)) if (w.length >= 4 && labels.includes(w)) return true;
  }
  return false;
}

export interface Candidate {
  url: string;
  title?: string | null;
  description?: string | null;
}

/** Structural quality adjustment in [−3, +3], from the URL and title only. */
export function sourceQuality(c: Candidate, t: Pick<Terms, "entities">): number {
  let u: URL;
  try {
    u = new URL(c.url);
  } catch {
    return 0;
  }
  const path = u.pathname.toLowerCase();
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  let q = 0;
  let pathBonus = 0;
  for (const [re, w] of PATH_POSITIVE) if (re.test(path)) pathBonus += w;
  q += Math.min(pathBonus, 2);
  if (/^(docs?|developers?|api|research|papers?|archive|data|support)\./.test(host)) q += 0.5;
  if (hostNamesEntity(host, t.entities)) q += 1.5;
  let neg = 0;
  for (const [re, w] of TITLE_NEGATIVE) if (re.test((c.title ?? "").trim())) neg += w;
  q -= Math.min(neg, 3);
  if (/[?&](utm_[a-z]+|ref|aff|affiliate|fbclid|gclid)=/i.test(u.search)) q -= 0.5;
  if (path === "/" || path === "") q -= 0.5;
  return Math.max(-QUALITY_MAX, Math.min(QUALITY_MAX, Math.round(q * 100) / 100));
}

export interface Ranked<T> {
  item: T;
  relevance: number;
  quality: number;
  rank: number;
}

const titleKey = (t: string | null | undefined): string => (t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Orders search results for reading. rank = relevance + quality; zero-relevance results keep rank 0, sort last and
 * should never be read. Syndicated copies (same 3+ word title on another host) are dropped; a second result from a host
 * already seen waits behind results from new hosts. Ties keep search order.
 */
export function rankCandidates<T extends Candidate>(items: readonly T[], terms: Terms): Array<Ranked<T>> {
  const scored = items.map((item, i) => {
    const rel = relevance(`${item.title ?? ""} ${item.description ?? ""} ${item.url}`, terms);
    const quality = rel > 0 ? sourceQuality(item, terms) : 0;
    return { item, relevance: rel, quality, rank: rel > 0 ? Math.max(0.01, rel + quality) : 0, i };
  });
  scored.sort((a, b) => b.rank - a.rank || a.i - b.i);
  const relevant = scored.filter((x) => x.relevance > 0);
  const rest = scored.filter((x) => x.relevance <= 0);
  const titles = new Set<string>();
  const unique = relevant.filter((x) => {
    const k = titleKey(x.item.title);
    if (k.split(" ").length < 3) return true;
    if (titles.has(k)) return false;
    titles.add(k);
    return true;
  });
  const hosts = new Set<string>();
  const first: typeof unique = [];
  const later: typeof unique = [];
  for (const x of unique) {
    const h = hostOf(x.item.url);
    if (h && hosts.has(h)) later.push(x);
    else {
      if (h) hosts.add(h);
      first.push(x);
    }
  }
  return [...first, ...later, ...rest].map(({ item, relevance: r, quality, rank }) => ({ item, relevance: r, quality, rank }));
}

function registrable(host: string): { sld: string; joined: string } | null {
  const l = host.split(".").filter(Boolean);
  if (l.length < 2) return null;
  const cc = l.length >= 3 && l[l.length - 1]!.length === 2 && /^(co|com|org|net|gov|ac|edu|ne|or|go|gob|gv|mil)$/.test(l[l.length - 2]!);
  const n = cc ? 3 : 2;
  return { sld: l[l.length - n]!, joined: alnum(l.slice(l.length - n).join("")) };
}
const OWNER_SUFFIX = /^(cloud|ai|labs?|hq|inc|corp|research|dev|docs|platform|studio|group|global|tech)$/;

/**
 * Whether the host's registrable domain belongs to the named maker: its own name ("openai.com", "docs.x.ai" for xAI), the
 * name plus a corporate suffix ("alibabacloud.com"), or a distinctive word of the name as the whole domain. A domain that
 * merely contains the name ("deepseek-news.com") is not the maker's.
 */
export function hostOwnedBy(host: string, names: readonly string[]): boolean {
  const r = registrable(host.toLowerCase().replace(/^www\./, ""));
  if (!r) return false;
  const sld = alnum(r.sld);
  for (const raw of names.flatMap((n) => n.split(/\s*[/|]\s*/))) {
    const joined = alnum(raw);
    if (joined.length < 2) continue;
    if (joined === sld || joined === r.joined) return true;
    if (joined.length >= 4 && sld.startsWith(joined) && OWNER_SUFFIX.test(sld.slice(joined.length))) return true;
    for (const w of raw.toLowerCase().split(/[^a-z0-9]+/)) if (w.length >= 4 && w === sld) return true;
  }
  return false;
}

export type Authority = "first_party" | "document" | "secondary";

/** How authoritative a URL is for a precise fact, from structure alone: the maker's own site, a document-shaped page, or secondary. */
export function evidenceAuthority(url: string | null, entities: readonly string[]): Authority {
  if (!url) return "secondary";
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "secondary";
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (hostOwnedBy(host, entities)) return "first_party";
  if (PATH_POSITIVE.some(([re, w]) => w >= 1 && re.test(u.pathname.toLowerCase())) || /^(docs?|developers?|api|research|papers?|data)\./.test(host)) return "document";
  return "secondary";
}

/** A comparison, ranking, tracker or price-roundup page. */
export function aggregatorLike(url: string | null, title: string | null): boolean {
  const t = `${title ?? ""} ${url ?? ""}`.toLowerCase();
  return /\b(compar(e|ison|isons)|vs\.?|versus|rankings?|ranked|leaderboard|tracker|roundup|alternatives|cheat[\s-]?sheet|best|top \d+)\b/.test(t) || /\b(pricing|prices|costs?)\b.*\b(guide|calculator|all|every|llm|models)\b/.test(t);
}
