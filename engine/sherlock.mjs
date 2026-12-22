// Sherlock's daily real estate market brief, run on GitHub Actions before the 9am standup.
// Pulls the last day's news from Google News feeds (Bengaluru first, then India), drops stories already
// reported, asks a free OpenRouter model to pick what matters, and posts a short bullet brief to HQ.
// Every link in the brief comes from the feed, never from the model (the Fable verifier step in code).
import { readFile, writeFile } from 'node:fs/promises';
import { encryptJSON, decryptJSON } from '../assets/crypto.js';

const FILE = new URL('../data/hq.enc.json', import.meta.url);
const PASS = process.env.HQ_PASSPHRASE, KEY = process.env.OPENROUTER_API_KEY;
if (!PASS) throw new Error('HQ_PASSPHRASE secret is not set');
if (!KEY) { console.log('No OPENROUTER_API_KEY: Sherlock skipped'); process.exit(0); }
const d = await decryptJSON(JSON.parse(await readFile(FILE, 'utf8')), PASS);
d.team ||= {}; d.updates ||= {};
const now = Date.now();

const QUERIES = [
  ['launch', 'Bengaluru new residential project launch'], ['launch', 'Bengaluru plotted development launch'],
  ['launch', 'Bangalore real estate developer launches project'], ['rera', 'Karnataka RERA'], ['rera', 'K-RERA Bengaluru'],
  ['rera', 'RERA order homebuyers'], ['rera', 'RERA registration new rules'], ['market', 'Bengaluru real estate'],
  ['market', 'Bengaluru property prices housing sales'], ['market', 'India housing sales developers quarter'],
];
const decode = (s) => String(s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
const tag = (x, t) => decode((x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1]);
const items = [];
for (const [type, q] of QUERIES) {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:1d')}&hl=en-IN&gl=IN&ceid=IN:en`;
    const xml = await (await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } })).text();
    for (const it of xml.split('<item>').slice(1, 12)) {
      const title = tag(it, 'title'), link = tag(it, 'link'), date = Date.parse(tag(it, 'pubDate')), source = tag(it, 'source');
      if (title && link && now - date < 36 * 3600e3) items.push({ type, title, link, date, source });
    }
  } catch (e) { console.log('feed failed', q, e.message); }
}
// Prospect watch: news about brokerages in our prospect database becomes a dated signal (pain-tagged on the Mac mini).
{
  const strip = (n) => String(n).replace(/\(.*?\)/g, '').replace(/\b(pvt|private|ltd|limited|llp|india)\b\.?/gi, '').replace(/\s+/g, ' ').trim();
  const ps = (d.prospects || []).filter((p) => strip(p.company).length >= 6);
  const hits = [];
  const match = (it) => ps.filter((p) => it.title.toLowerCase().includes(strip(p.company).toLowerCase()));
  for (const it of items) for (const p of match(it)) hits.push({ company: p.company, title: it.title, link: it.link, date: new Date(it.date).toISOString().slice(0, 10) });
  // Rotate through prospects: 8 targeted searches a day, best tier first.
  const order = [...ps].sort((a, b) => String(a.tier || 'C').localeCompare(String(b.tier || 'C')) || (b.score || 0) - (a.score || 0));
  const start = (d.watchCursor || 0) % Math.max(order.length, 1);
  for (const p of [...order.slice(start), ...order.slice(0, start)].slice(0, 8)) {
    try {
      const q = `"${strip(p.company)}" Bengaluru when:30d`;
      const xml = await (await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`, { headers: { 'User-Agent': 'Mozilla/5.0' } })).text();
      for (const it of xml.split('<item>').slice(1, 4)) {
        const title = tag(it, 'title'), link = tag(it, 'link'), date = Date.parse(tag(it, 'pubDate'));
        if (title && title.toLowerCase().includes(strip(p.company).toLowerCase())) hits.push({ company: p.company, title, link, date: new Date(date).toISOString().slice(0, 10) });
      }
    } catch (e) { console.log('watch failed', p.company, e.message); }
  }
  d.watchCursor = start + 8;
  const known = new Set((d.watchSeen || []));
  const fresh = hits.filter((h) => !known.has(h.company + '|' + h.title));
  if (fresh.length) {
    d.prospectSignals = [...(d.prospectSignals || []), ...fresh].slice(-200);
    d.watchSeen = [...fresh.map((h) => h.company + '|' + h.title), ...(d.watchSeen || [])].slice(0, 600);
    const t = now + 1;
    d.updates[`u${t}-sherlock`] = { agent: 'sherlock', kind: 'lead', title: `${fresh.length} new signal${fresh.length > 1 ? 's' : ''} on our prospects`, body: ['Fable: GOAL MET (headlines that name a prospect)', ...fresh.slice(0, 6).map((h) => `- **${h.company}:** ${h.title.replace(/ - [^-]+$/, '').slice(0, 110)} ${h.link}`)].join('\n'), ts: t, needsDave: false, done: false, source: 'sherlock' };
  }
  console.log(`watch: ${ps.length} prospects, ${fresh.length} new signals`);
  await writeFile(FILE, JSON.stringify(await encryptJSON(d, PASS)) + '\n');
}
const seen = new Set(d.sherlockSeen || []);
const key = (t) => t.toLowerCase().replace(/ - [^-]+$/, '').replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80);
const fresh = [], keys = new Set();
for (const it of items.sort((a, b) => b.date - a.date)) { const k = key(it.title); if (seen.has(k) || keys.has(k)) continue; keys.add(k); fresh.push(it); }
const list = fresh.slice(0, 45);
console.log(`feeds: ${items.length} stories, ${list.length} new`);
if (!list.length) { console.log('Nothing new today'); process.exit(0); }

const prompt = `You are Sherlock, the market intelligence agent for Pipeline & Co., which sells an AI lead system and CRM to real estate brokerages and developer channel partners in India (home market: Bengaluru). Dave, the founder, wants a short daily brief on the real estate market: new project launches, RERA updates, and market moves.

TODAY'S NEW STORIES (numbered; only these exist):
${list.map((it, i) => `${i + 1}. [${it.type}] ${it.title} (${it.source}, ${new Date(it.date).toISOString().slice(0, 10)})`).join('\n')}

Pick only stories that matter to a Bengaluru real estate business. Careful: "Bengal" (West Bengal, Kolkata) is NOT Bengaluru. Only call something a Bengaluru story if the headline says Bengaluru, Bangalore or Karnataka. An investment plan is not a project launch. Bengaluru and Karnataka first; other cities only for big national RERA rules or market data. Skip ads, listicles, opinion fluff, duplicates and anything not about real estate.
For each pick write one short line (max 18 words) from the headline only: what happened (developer, project, area, size if in the headline). Do not add facts that are not in the headline. Then for at most 2 picks, one line "for Pipeline": who to call or why it matters (for example, a developer launching in North Bengaluru needs channel-partner brokerages to sell it).

Reply with JSON only:
{"launches":[{"n":1,"line":"..."}],"rera":[{"n":2,"line":"..."}],"market":[{"n":3,"line":"..."}],"pipeline":[{"n":1,"line":"..."}]}
At most 4 launches, 3 rera, 3 market, 2 pipeline. Empty arrays are fine.`;

const SKIP = /lyria|toolcall|lfm-|nano|1\.7b|3b-|vl-mini/i;
const PREFERRED = ['z-ai/glm', 'nvidia/nemotron-3-ultra', 'google/gemma-4-31b', 'nvidia/nemotron-3.5-super', 'prime-intellect/', 'google/gemma', 'deepseek/', 'qwen/', 'meta-llama/', 'mistralai/', 'nvidia/'];
const free = ((await (await fetch('https://openrouter.ai/api/v1/models')).json()).data || [])
  .filter((m) => m.id.endsWith(':free') && !m.id.startsWith('~') && !SKIP.test(m.id) && (m.context_length || 0) >= 32000 && Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0).map((m) => m.id);
const models = [...new Set([...PREFERRED.flatMap((p) => free.filter((id) => id.startsWith(p))), ...free])].slice(0, 6);
let out = null, used = '';
for (let pass = 0; pass < 2 && !out; pass++) {
  if (pass) { console.log('All models busy; waiting 25s and trying again'); await new Promise((r) => setTimeout(r, 25000)); }
  for (const model of models) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'X-Title': 'Pipeline HQ Sherlock' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.2, max_tokens: 8000, reasoning: { effort: 'low' } }) });
      const raw = await res.text();
      if (!res.ok) { console.log(model, res.status, raw.slice(0, 160).replace(/\s+/g, ' ')); if (/per-day/i.test(raw)) { pass = 9; break; } continue; }
      const msg = JSON.parse(raw).choices?.[0]?.message || {}; const t = msg.content?.includes('{') ? msg.content : (msg.reasoning || msg.content || '');
      if (!t.includes('{')) { console.log(model, 'empty answer'); continue; }
      out = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); used = model; break;
    } catch (e) { console.log(model, e.message); }
  }
}
if (!out) {
  // Fallback with no model: newest Bengaluru/Karnataka headlines per section, straight from the feeds.
  console.log('No model answered: posting headlines from the feeds');
  const local = (it) => /bengaluru|bangalore|karnataka|k-rera/i.test(it.title);
  const top = (type, n) => list.map((it, i) => ({ it, n: i + 1 })).filter(({ it }) => it.type === type && (type === 'rera' || local(it))).slice(0, n)
    .map(({ it, n }) => ({ n, line: it.title.replace(/ - [^-]+$/, '') }));
  out = { launches: top('launch', 4), rera: top('rera', 3), market: top('market', 3), pipeline: [] }; used = 'feeds only (free models busy)';
}
// Verifier: keep only picks that point at a real story; links come from the feed.
// Launches and 'for Pipeline' notes must be about Bengaluru/Karnataka by the headline itself (Bengal is not Bengaluru).
const LOCAL = /bengaluru|bangalore|karnataka|k-rera/i;
for (const k of ['launches', 'pipeline']) out[k] = (Array.isArray(out[k]) ? out[k] : []).filter((p) => LOCAL.test(list[p?.n - 1]?.title || ''));
const pick = (arr, max) => (Array.isArray(arr) ? arr : []).filter((p) => Number.isInteger(p?.n) && list[p.n - 1] && p.line).slice(0, max);
const sec = { launches: pick(out.launches, 4), rera: pick(out.rera, 3), market: pick(out.market, 3), pipeline: pick(out.pipeline, 2) };
const total = sec.launches.length + sec.rera.length + sec.market.length;
if (!total) { console.log('Model picked nothing usable'); process.exit(0); }
const line = (p) => `- ${String(p.line).replace(/\s+/g, ' ').slice(0, 160)} ${list[p.n - 1].link}`;
const body = [used.startsWith('feeds only') ? `Fable: PARTIALLY MET (free AI models were busy, so these are today's headlines without the "for Pipeline" notes)` : `Fable: GOAL MET (${total} stories from today's news, every link from the source feed)`,
  sec.launches.length && 'New projects:', ...sec.launches.map(line),
  sec.rera.length && 'RERA:', ...sec.rera.map(line),
  sec.market.length && 'Market:', ...sec.market.map(line),
  sec.pipeline.length && 'For Pipeline:', ...sec.pipeline.map((p) => `- ${String(p.line).slice(0, 160)}`),
].filter(Boolean).join('\n');
const date = new Date(now + 330 * 60000).toISOString().slice(0, 10);
d.updates[`u${now}-sherlock`] = { agent: 'sherlock', kind: 'research', title: `Market brief ${date}: ${sec.launches.length} launches, ${sec.rera.length} RERA, ${sec.market.length} market`, body, ts: now, needsDave: false, done: false, source: 'sherlock' };
d.team.sherlock = { ...{ name: 'Sherlock', title: 'Specialist agent', order: 9, kind: 'specialist', lane: 'Daily market brief: launches, RERA, market; intel on a named brokerage or developer', ...(d.team.sherlock || {}) }, status: 'idle', statusText: 'Brief posted', focus: `Daily market brief: ${total} stories today. Next brief tomorrow before 9am.`, lastUpdate: now };
d.sherlockSeen = [...[...sec.launches, ...sec.rera, ...sec.market].map((p) => key(list[p.n - 1].title)), ...(d.sherlockSeen || [])].slice(0, 400);
await writeFile(FILE, JSON.stringify(await encryptJSON(d, PASS)) + '\n');
console.log(`Sherlock posted ${total} stories with ${used}`);
