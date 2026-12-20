// 9am IST standup on GitHub Actions. Reads HQ data, asks a free OpenRouter model to run the standup
// as the team (answering Dave's unread messages first), and writes the updates back, encrypted.
// Secrets: HQ_PASSPHRASE, OPENROUTER_API_KEY.
import { readFile, writeFile } from 'node:fs/promises';
import { encryptJSON, decryptJSON } from '../assets/crypto.js';

const FILE = new URL('../data/hq.enc.json', import.meta.url);
const PASS = process.env.HQ_PASSPHRASE, KEY = process.env.OPENROUTER_API_KEY;
if (!PASS) throw new Error('HQ_PASSPHRASE secret is not set');
const d = await decryptJSON(JSON.parse(await readFile(FILE, 'utf8')), PASS);
d.team ||= {}; d.updates ||= {}; d.inbox ||= {};
const save = async () => writeFile(FILE, JSON.stringify(await encryptJSON(d, PASS)) + '\n');
const now = Date.now();
const today = new Date(now + 330 * 60000).toISOString().slice(0, 10);

if (!KEY) {
  const id = `u${now}-ceo`;
  if (!Object.values(d.updates).some((u) => u.source === 'standup-skip' && u.day === today)) {
    d.updates[id] = { agent: 'ceo', kind: 'decision', title: 'Add the OpenRouter key so the 9am standup can run', body: 'The daily standup runs on GitHub Actions and needs an OPENROUTER_API_KEY secret in the pipeline-hq repo (Settings, Secrets and variables, Actions). Free models cost nothing.', ts: now, needsDave: true, done: false, source: 'standup-skip', day: today };
    await save();
  }
  console.log('No OPENROUTER_API_KEY: posted a reminder');
  process.exit(0);
}

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const BRIEF = html.slice(html.indexOf('const BRIEF=`') + 13, html.indexOf('`;', html.indexOf('const BRIEF=`')));
const team = Object.entries(d.team).map(([id, a]) => ({ agent: id, name: a.name, status: a.status, focus: a.focus }));
const ups = Object.entries(d.updates).map(([id, u]) => ({ id, ...u })).sort((a, b) => b.ts - a.ts);
const unread = Object.entries(d.inbox).map(([id, m]) => ({ id, ...m })).filter((m) => !m.read).sort((a, b) => a.ts - b.ts);
const files = Object.values(d.files || {}).filter((f) => !f.removed).sort((a, b) => b.ts - a.ts);
const open = ups.filter((u) => u.needsDave && !u.done);

const prompt = `You are the Pipeline & Co. executive team and its two specialist agents running the daily 9am standup (India). Date: ${today}.
COMPANY AND TEAM BRIEF:
${BRIEF}

WHAT THE TEAM ALREADY KNOWS (from Dave's Pipeline & Co. folder; INTERNAL sections never go to clients):
${d.knowledge || '(not synced yet)'}

FILES DAVE ATTACHED (newest first): ${files.length ? files.slice(0, 6).map((f) => `\n--- ${f.name}${f.note ? ' (note: ' + f.note + ')' : ''}\n${f.text ? f.text.slice(0, 8000) : '(no readable text)'}`).join('') : 'none'}

AGENT CARDS NOW: ${JSON.stringify(team)}
ITEMS WAITING ON DAVE: ${JSON.stringify(open.map((u) => ({ id: u.id, agent: u.agent, title: u.title })))}
RECENT UPDATES (newest first, do not repeat these): ${JSON.stringify(ups.slice(0, 20).map((u) => ({ agent: u.agent, kind: u.kind, title: u.title, body: String(u.body || '').slice(0, 300) })))}
DAVE'S UNREAD MESSAGES (answer every one): ${JSON.stringify(unread.map((m) => ({ id: m.id, to: m.to, body: m.body })))}

TASK: First answer each of Dave's messages as the right agent, doing the work in the body. Then each agent with a genuinely new, useful next step posts one update. Always include one CEO update titled "9am standup" summarising in 3 to 5 lines what each agent is doing today and what is waiting on Dave. You have no web access: do not state current facts, prices or company details you cannot verify; say what should be checked instead. Never invent clients, results or prices. What you can't do from here: send emails or WhatsApp, load or start EVA, browse the web, or edit files. Never say you are doing those; say "ready for Dave to run in Claude Code" instead. The DwellWell proposal is sent by Dave himself, never through EVA (EVA is only for cold outreach). You cannot edit board memory or any file: never claim you recorded something there. Older messages may already be handled: only flag something as waiting on Dave if ITEMS WAITING ON DAVE lists it.

Reply with JSON only:
{"updates":[{"agent":"ceo|cro|cmo|cfo|cto|coo|leads|research|sherlock","kind":"update|decision|lead|research|meeting","title":"max 90 chars","body":"Fable verdict line, then 3-5 short bullet points starting with - , about 60 words total; Dave hates long text","needsDave":false}],
"cards":[{"agent":"id","status":"idle|working|waiting|blocked","statusText":"2-3 words","focus":"one line"}],
"answered":["message ids"],"resolved":["waiting item ids now settled"]}
At most 8 updates.`;

const PREFERRED = ['z-ai/glm', 'nvidia/nemotron-3-ultra', 'google/gemma-4-31b', 'nvidia/nemotron-3.5-super', 'prime-intellect/', 'google/gemma', 'deepseek/', 'qwen/', 'meta-llama/', 'mistralai/', 'nvidia/'];
const SKIP = /lyria|toolcall|lfm-|nano|1\.7b|3b-|vl-mini/i;
const free = ((await (await fetch('https://openrouter.ai/api/v1/models')).json()).data || [])
  .filter((m) => m.id.endsWith(':free') && !m.id.startsWith('~') && !SKIP.test(m.id) && (m.context_length || 0) >= 32000 && Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0).map((m) => m.id);
const ordered = [...new Set([...PREFERRED.flatMap((p) => free.filter((id) => id.startsWith(p) || id.startsWith('~' + p))), ...free])].slice(0, 5).concat('openrouter/free');
let out = null, used = '';
for (const model of ordered) {
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'X-Title': 'Pipeline HQ standup' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.4, max_tokens: 8000, reasoning: { effort: 'low' } }) });
    if (!res.ok) { console.log(model, res.status); if (res.status === 429) await new Promise((r) => setTimeout(r, 4000)); continue; }
    const msg = (await res.json()).choices?.[0]?.message || {}; const t = msg.content?.includes('{') ? msg.content : (msg.reasoning || msg.content || '');
    if (!t.includes('{')) { console.log(model, 'empty answer'); continue; }
    out = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); used = model; break;
  } catch (e) { console.log(model, e.message); }
}
if (!out) { console.log('No model answered: no standup posts today'); process.exit(0); }

const ids = new Set(Object.keys(d.team));
const KINDS = ['update', 'decision', 'lead', 'research', 'meeting'];
(out.updates || []).filter((u) => ids.has(u.agent) && u.title).slice(0, 8).forEach((u, i) => {
  d.updates[`u${now + i}-${u.agent}`] = { agent: u.agent, kind: KINDS.includes(u.kind) ? u.kind : 'update', title: String(u.title).slice(0, 140), body: String(u.body || '').slice(0, 4000), ts: now + i, needsDave: !!u.needsDave, done: false, source: 'standup' };
  d.team[u.agent].lastUpdate = now + i;
});
for (const c of out.cards || []) if (ids.has(c.agent)) Object.assign(d.team[c.agent], { status: ['idle', 'working', 'waiting', 'blocked'].includes(c.status) ? c.status : 'idle', statusText: String(c.statusText || '').slice(0, 40), focus: String(c.focus || '').slice(0, 200), lastUpdate: now });
for (const id of out.answered || []) if (d.inbox[id]) d.inbox[id].read = true;
for (const id of out.resolved || []) if (d.updates[id]?.needsDave) d.updates[id].done = true;
await save();
console.log(`standup done with ${used}: ${(out.updates || []).length} updates`);
