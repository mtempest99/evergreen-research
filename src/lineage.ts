// Source independence. Ten sites carrying one Reuters story are one source, not ten. Deterministic tiers, no model:
// canonical URL, a hash of the normalised text, 5-gram shingle overlap (near-duplicate at Jaccard ≥ 0.8), shared long
// quotes, wire-service bylines and republication links. `unknown` never counts as corroboration.
import type { EvidenceClass, Independence, OriginType } from "./types.ts";

export const NEAR_DUPLICATE = 0.8;
export const SHARED_QUOTE_WORDS = 12;
const THIN_TEXT_WORDS = 40;

const TRACKING = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|mc_[a-z]+|ref|ref_src|cmpid|ocid|igshid|_ga|_gl)$/i;

/** One canonical form per address: lower-case host without www./amp./m., no tracking parameters, sorted query, no trailing slash or /amp. */
export function canonicalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|amp|m)\./, "");
  if (!host) return null;
  const port = u.port && !((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) ? `:${u.port}` : "";
  const keep = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const q = new URLSearchParams(keep).toString();
  const path = u.pathname.replace(/\/amp\/?$/i, "").replace(/\/+$/, "");
  return `${u.protocol}//${host}${port}${path}${q ? `?${q}` : ""}`;
}

const words = (t: string): string[] => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

export function normalisedText(t: string): string {
  return words(t).join(" ");
}

/** SHA-256 (hex) of the normalised text. Uses Web Crypto: Node 20+, Workers, Deno, Bun, browsers. */
export async function contentHash(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalisedText(text)));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function shingles(text: string, n = 5): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  if (w.length < n) {
    if (w.length) out.add(w.join(" "));
    return out;
  }
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Quoted passages of 12+ words, normalised. */
export function quotedPassages(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/["“]([^"”]{40,600})["”]/g)) {
    const n = normalisedText(m[1]!);
    if (n.split(" ").length >= SHARED_QUOTE_WORDS) out.push(n);
  }
  return out;
}

const WIRES = ["reuters", "associated press", "the associated press", "ap", "canadian press", "the canadian press", "cp", "afp", "agence france-presse", "bloomberg news", "pa media", "dpa", "ansa", "efe"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The wire service a byline credits, on word boundaries ("ap" never matches inside "capital"). */
export function wireOfByline(byline: string): string | null {
  const b = byline.toLowerCase();
  return WIRES.find((w) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, "u").test(b)) ?? null;
}

const WIRE_ALIAS: Readonly<Record<string, string>> = { ap: "associated press", "the associated press": "associated press", cp: "canadian press", "the canadian press": "canadian press", "agence france-presse": "afp" };
const sameWire = (w: string | null): string | null => (w === null ? null : (WIRE_ALIAS[w] ?? w));
const WIRE_BYLINE = new RegExp(`(?:^|\\n|\\s)(?:by\\s+)?(?:${WIRES.map(esc).join("|")})\\s*(?:\\(|\\-|\\u2014|\\u2013|\\|)`, "i");
const WIRE_DATELINE = /\b[A-Z][A-Z .,'-]{2,30}\s*\((?:Reuters|AP|CP|AFP|Bloomberg)\)\s*[-—–]/;
const PRESS_RELEASE = /\b(press release|for immediate release|globe ?newswire|business ?wire|pr ?newswire|accesswire|media contact)\b/i;
const AGGREGATOR_HOSTS = ["news.google.com", "flipboard.com", "msn.com", "yahoo.com", "feedly.com", "newsbreak.com", "smartnews.com", "ground.news", "apple.news"];
const OFFICIAL_SUFFIX = [/\.gov(\.[a-z]{2})?$/, /\.gc\.ca$/, /\.gouv\.[a-z.]+$/, /\.europa\.eu$/, /\.int$/, /\.mil$/, /\.gov\.[a-z]{2}$/];

/** Where a page's content came from, by deterministic rules (never by a model). */
export function originType(i: { url: string; text: string; republishesUrl?: string | null }): OriginType {
  let host = "";
  try {
    host = new URL(i.url).hostname.toLowerCase();
  } catch {
    return "unknown";
  }
  if (AGGREGATOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return "aggregator";
  if (OFFICIAL_SUFFIX.some((r) => r.test(host))) return "official_data";
  const head = i.text.slice(0, 2500);
  if (WIRE_DATELINE.test(head) || WIRE_BYLINE.test(head)) return /^(www\.)?(reuters|apnews|afp|thecanadianpress)\.com$/.test(host) ? "wire" : "republication";
  if (PRESS_RELEASE.test(head)) return "press_release";
  if (i.republishesUrl) return "republication";
  return "original";
}

/** The evidence class of a source, from its origin and lineage position. */
export function evidenceClass(o: { origin: OriginType; independence: Independence; firstInLineage: boolean; speculative?: boolean }): EvidenceClass {
  if (o.speculative) return "speculation";
  if (o.origin === "official_data" || o.origin === "press_release") return o.firstInLineage ? "primary_source" : "repetition";
  if (!o.firstInLineage || o.independence === "duplicate") return "repetition";
  if (o.independence === "independent") return o.origin === "original" || o.origin === "wire" ? "independent_corroboration" : "secondary_report";
  if (o.origin === "original" && o.independence === "unknown") return "secondary_report";
  return o.origin === "unknown" ? "unsupported_assertion" : "secondary_report";
}

export interface SourceDoc {
  id: string;
  url: string;
  text: string;
  origin?: OriginType;
  /** The byline or credit line ("Reuters", "By Jane Roe"), if known. */
  byline?: string | null;
  /** The page names another as its original (canonical link or `isBasedOn` on another site). */
  republishesUrl?: string | null;
}

export interface LineageResult {
  id: string;
  independence: Independence;
  /** Sources with one root are one lineage: count roots, not pages. */
  lineageRoot: string;
  /** The rule that decided it. */
  tier: "canonical_url" | "content_hash" | "near_duplicate" | "shared_quote" | "wire" | "independent" | "unknown" | "republication" | "ambiguous";
}

export interface AmbiguousPair {
  a: string;
  b: string;
  jaccard: number;
}

/**
 * Collapses sources into lineages, in input order (put what you already hold first, oldest first). The first source of a
 * lineage is its root and `independent` when no rule links it; later linked sources are `duplicate` (same canonical URL,
 * same text, or ≥ 0.8 shingle overlap) or `shared_origin` (shared long quotes, the same wire, or a named republication).
 * Thin pages are `unknown`. Pairs the rules cannot settle (Jaccard 0.5–0.8, or one shared quote among others) are
 * returned in `ambiguous`, and the later source is `unknown`, never silently `independent`.
 */
export async function collapseLineages(docs: readonly SourceDoc[]): Promise<{ results: LineageResult[]; ambiguous: AmbiguousPair[] }> {
  const prepared = await Promise.all(
    docs.map(async (d) => ({
      d,
      canon: canonicalUrl(d.url),
      norm: normalisedText(d.text),
      hash: await contentHash(d.text),
      sh: shingles(d.text),
      quotes: quotedPassages(d.text),
      thin: words(d.text).length < THIN_TEXT_WORDS,
      wire: sameWire(d.byline ? wireOfByline(d.byline) : null) ?? (d.origin === "wire" ? "wire" : null),
      based: d.republishesUrl ? canonicalUrl(d.republishesUrl) : null,
    })),
  );
  type P = (typeof prepared)[number];
  const shared = (p: P, q: P): number => p.quotes.filter((x) => q.quotes.includes(x) || q.norm.includes(x)).length;
  const results: LineageResult[] = [];
  const ambiguous: AmbiguousPair[] = [];
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i]!;
    if (p.thin) {
      results.push({ id: p.d.id, independence: "unknown", lineageRoot: p.d.id, tier: "unknown" });
      continue;
    }
    let linked: LineageResult | null = null;
    let doubtful = false;
    for (let j = 0; j < i && !linked; j++) {
      const q = prepared[j]!;
      if (q.thin) continue;
      const root = results[j]!.lineageRoot;
      if (p.based !== null && p.based === q.canon) linked = { id: p.d.id, independence: "shared_origin", lineageRoot: root, tier: "republication" };
      else if (p.canon !== null && p.canon === q.canon) linked = { id: p.d.id, independence: "duplicate", lineageRoot: root, tier: "canonical_url" };
      else if (p.hash === q.hash) linked = { id: p.d.id, independence: "duplicate", lineageRoot: root, tier: "content_hash" };
      else {
        const jac = jaccard(p.sh, q.sh);
        if (jac >= NEAR_DUPLICATE) linked = { id: p.d.id, independence: "duplicate", lineageRoot: root, tier: "near_duplicate" };
        else if (shared(p, q) > 0) {
          const n = shared(p, q);
          if (n >= 2 || n === p.quotes.length) linked = { id: p.d.id, independence: "shared_origin", lineageRoot: root, tier: "shared_quote" };
          else {
            ambiguous.push({ a: q.d.id, b: p.d.id, jaccard: jac });
            doubtful = true;
          }
        } else if (p.wire && q.wire && p.wire === q.wire && jac >= 0.3) linked = { id: p.d.id, independence: "shared_origin", lineageRoot: root, tier: "wire" };
        else if (jac >= 0.5) {
          ambiguous.push({ a: q.d.id, b: p.d.id, jaccard: jac });
          doubtful = true;
        }
      }
    }
    if (!linked && (p.d.origin === "republication" || p.based !== null)) {
      linked =
        p.based !== null
          ? { id: p.d.id, independence: "shared_origin", lineageRoot: p.based, tier: "republication" }
          : p.wire && p.wire !== "wire"
            ? { id: p.d.id, independence: "shared_origin", lineageRoot: `wire:${p.wire}`, tier: "wire" }
            : { id: p.d.id, independence: "unknown", lineageRoot: p.d.id, tier: "republication" };
    }
    if (!linked && doubtful) linked = { id: p.d.id, independence: "unknown", lineageRoot: p.d.id, tier: "ambiguous" };
    results.push(linked ?? { id: p.d.id, independence: "independent", lineageRoot: p.d.id, tier: "independent" });
  }
  return { results, ambiguous };
}

/** Only `independent` sources corroborate; `unknown`, `duplicate` and `shared_origin` never do. */
export const countsAsCorroboration = (r: Pick<LineageResult, "independence">): boolean => r.independence === "independent";
