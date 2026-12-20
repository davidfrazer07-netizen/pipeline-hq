// Free web access for the team: Google News search (RSS) + Jina reader for full pages.
// Works in the browser (through r.jina.ai, which allows this site) and in Node (GitHub Actions).
// No keys, no cost. Returns plain text with source URLs for the model to cite.

const JINA = 'https://r.jina.ai/';
const isNode = typeof window === 'undefined';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, { signal, timeout = 25000, headers = {} } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  signal?.addEventListener?.('abort', () => ctl.abort(), { once: true });
  try {
    const r = await fetch(url, { signal: ctl.signal, headers });
    if (!r.ok) throw new Error(`${r.status}`);
    return await r.text();
  } finally { clearTimeout(t); }
}

const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/<[^>]+>/g, '').trim();

function parseRss(xml) {
  const out = [];
  for (const it of xml.split('<item>').slice(1)) {
    const title = decode((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    const url = decode((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
    const snip = decode((it.match(/<description>([\s\S]*?)<\/description>/) || [])[1]);
    const date = decode((it.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1]);
    const src = decode((it.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1]);
    if (url.startsWith('http')) out.push({ title, url, snip: snip.startsWith(title.split(' - ')[0].slice(0, 40)) ? '' : snip, date, src });
  }
  return out;
}

// Browser can't fetch RSS directly (CORS), so it goes through Jina with the raw feed returned.
async function feed(url, signal) {
  if (isNode) return get(url, { signal });
  return get(JINA + url, { signal, headers: { 'X-Return-Format': 'html', Accept: 'text/html' } });
}

// Search: Google News (official RSS, ranked by relevance, last 12 months). Bing's RSS was tried and gave off-topic results.
export async function search(q, { signal, n = 6 } = {}) {
  let hits = [];
  try {
    const gn = `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:1y')}&hl=en-IN&gl=IN&ceid=IN:en`;
    hits = parseRss(await feed(gn, signal)).map((h) => ({ ...h, news: true }));
  } catch { /* fall through */ }
  return hits.slice(0, n);
}

// Read one page as text through Jina.
export async function read(url, { signal, max = 3500 } = {}) {
  const t = await get(JINA + url, { signal, timeout: 30000, headers: { Accept: 'text/plain', 'X-Retain-Images': 'none' } });
  const body = t.includes('Markdown Content:') ? t.slice(t.indexOf('Markdown Content:') + 17) : t;
  return body.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

// Ask the model what to look up, run the searches, read the best pages,
// and return a block of live results to drop into the team prompt.
// chat(prompt) must return the model's text.
export async function research(questions, chat, { signal, today = '', maxQueries = 3, maxPages = 3 } = {}) {
  const log = [];
  let queries = [];
  try {
    const plan = await chat(`Today is ${today}. Pipeline & Co. sells an AI lead system and CRM to real estate brokerages in India (Bengaluru first).
Dave asked the team the following. Decide what to look up on the web to answer with current, real facts.
${questions}

Reply with JSON only: {"queries":["short web search, 3-8 keywords, add Bengaluru/India/2026 when it helps"]}
At most ${maxQueries} queries. If nothing needs the web, reply {"queries":[]}.`);
    const j = JSON.parse(plan.slice(plan.indexOf('{'), plan.lastIndexOf('}') + 1));
    queries = (j.queries || []).map(String).filter(Boolean).slice(0, maxQueries);
  } catch (e) { log.push('planner: ' + e.message); }
  if (!queries.length) return { text: '', queries, sources: [], log };

  const results = [];
  for (const q of queries) {
    try { results.push({ q, hits: await search(q, { signal }) }); } catch (e) { log.push(`search "${q}": ${e.message}`); results.push({ q, hits: [] }); }
    if (!isNode) await wait(400);
  }
  // Read the top result of each query (skipping repeats), up to maxPages.
  const seen = new Set(), pages = [];
  for (const r of results) for (const h of r.hits.slice(0, 2)) {
    if (pages.length >= maxPages || h.news || seen.has(h.url) || /youtube\.com|facebook\.com|instagram\.com|x\.com|twitter\.com/.test(h.url)) continue;
    seen.add(h.url);
    try { pages.push({ url: h.url, title: h.title, text: await read(h.url, { signal }) }); } catch (e) { log.push(`read ${h.url}: ${e.message}`); }
    break;
  }
  const sources = [...new Set(results.flatMap((r) => r.hits.map((h) => h.url)))];
  const text = results.map((r) => `SEARCH: ${r.q}\n` + (r.hits.length ? r.hits.map((h, i) => `${i + 1}. ${h.title}${h.src ? ' [' + h.src + ']' : ''}${h.date ? ' (' + h.date.slice(0, 16) + ')' : ''}\n   ${h.url}\n${h.snip ? '\n   ' + h.snip.slice(0, 280) : ''}`).join('\n') : '   (no results)')).join('\n\n')
    + (pages.length ? '\n\nPAGES READ:\n' + pages.map((p) => `--- ${p.title}\n${p.url}\n${p.text}`).join('\n\n') : '');
  return { text, queries, sources, log };
}
