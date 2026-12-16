// Firecrawl as the search-and-read adapter (cloud or self-hosted). Swap this for Tavily, Exa, Brave or SearXNG: the
// library only needs url, title, description and page text.
//   FIRECRAWL_API_KEY=fc-... node examples/firecrawl.ts "How much did Harbourline Transit ridership grow in 2025?"
//   FIRECRAWL_API_URL=http://localhost:3002 node examples/firecrawl.ts "..."   (self-hosted)
import { collapseLineages, contentHash, originType, rankCandidates, tbsFor, termsOf } from "../src/index.ts";

const BASE = process.env.FIRECRAWL_API_URL ?? "https://api.firecrawl.dev";

export interface Hit {
  url: string;
  title: string;
  description: string;
  markdown: string;
}

/** One search with page text. `since` turns it into a delta search over the window since your last look. */
export async function firecrawlSearch(query: string, o: { limit?: number; since?: number } = {}): Promise<Hit[]> {
  const res = await fetch(`${BASE}/v2/search`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(process.env.FIRECRAWL_API_KEY ? { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` } : {}) },
    body: JSON.stringify({
      query,
      limit: o.limit ?? 8,
      ...(o.since ? { tbs: tbsFor(o.since, Date.now()) } : {}),
      scrapeOptions: { formats: [{ type: "markdown" }], onlyMainContent: true },
    }),
  });
  if (!res.ok) throw new Error(`search failed: HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { web?: Array<{ url: string; title?: string; description?: string; markdown?: string }> } };
  return (body.data?.web ?? []).map((w) => ({ url: w.url, title: w.title ?? "", description: w.description ?? "", markdown: w.markdown ?? "" }));
}

if (import.meta.main) {
  const question = process.argv[2] ?? "How much did Harbourline Transit ridership grow in 2025?";
  const hits = await firecrawlSearch(question);
  const ranked = rankCandidates(hits, termsOf(question));
  const { results } = await collapseLineages(ranked.map((r) => ({ id: r.item.url, url: r.item.url, text: r.item.markdown, origin: originType({ url: r.item.url, text: r.item.markdown }) })));
  for (const r of ranked) {
    const lin = results.find((x) => x.id === r.item.url)!;
    console.log(`${r.rank.toFixed(2).padStart(6)}  ${lin.independence.padEnd(13)} ${r.item.url}`);
  }
  const roots = new Set(results.filter((x) => x.independence === "independent").map((x) => x.lineageRoot));
  console.log(`\n${hits.length} results, ${roots.size} independent sources. Page hashes let a later delta pass spot changed pages:`, (await contentHash(hits[0]?.markdown ?? "")).slice(0, 12));
}
