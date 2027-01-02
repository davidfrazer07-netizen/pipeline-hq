// 9am IST standup on GitHub Actions. Reads HQ data, asks a free OpenRouter model to run the standup
// as the team (answering Dave's unread messages first), and writes the updates back, encrypted.
// Secrets: HQ_PASSPHRASE, OPENROUTER_API_KEY.
import { readFile, writeFile } from 'node:fs/promises';
import { encryptJSON, decryptJSON } from '../assets/crypto.js';
import { research } from '../assets/web.js';

const qT = (t=>/\?/.test(t)?t:'Approve: '+t.replace(/[.!:;\s]+$/,'')+'?');
const FILE = new URL('../data/hq.enc.json', import.meta.url);
const PASS = process.env.HQ_PASSPHRASE, KEY = process.env.OPENROUTER_API_KEY;
const ANSWER = process.env.HQ_MODE === 'answer'; // Start engine run: answer Dave's messages only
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
const unread = Object.entries(d.inbox).map(([id, m]) => ({ id, ...m })).filter((m) => !m.read && !m.mac && !/^\s*board\b/i.test(m.body || '')).sort((a, b) => a.ts - b.ts);
const files = Object.values(d.files || {}).filter((f) => !f.removed).sort((a, b) => b.ts - a.ts);
const open = ups.filter((u) => u.needsDave && !u.done);
if (ANSWER && !unread.length) { console.log('No unread messages'); process.exit(0); }

const PREFERRED = ['z-ai/glm', 'nvidia/nemotron-3-ultra', 'google/gemma-4-31b', 'nvidia/nemotron-3.5-super', 'prime-intellect/', 'google/gemma', 'deepseek/', 'qwen/', 'meta-llama/', 'mistralai/', 'nvidia/'];
const SKIP = /lyria|toolcall|lfm-|nano|1\.7b|3b-|vl-mini/i;
const free = ((await (await fetch('https://openrouter.ai/api/v1/models')).json()).data || [])
  .filter((m) => m.id.endsWith(':free') && !m.id.startsWith('~') && !SKIP.test(m.id) && (m.context_length || 0) >= 32000 && Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0).map((m) => m.id);
const ordered = [...new Set([...PREFERRED.flatMap((p) => free.filter((id) => id.startsWith(p) || id.startsWith('~' + p))), ...free])].slice(0, 6);
async function chat(p) {
  for (const model of ordered) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'X-Title': 'Pipeline HQ standup' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: p }], temperature: 0.2, max_tokens: 2000, reasoning: { effort: 'low' } }) });
      if (!res.ok) { if (res.status === 429) await new Promise((r) => setTimeout(r, 4000)); continue; }
      const m = (await res.json()).choices?.[0]?.message || {}; const t = m.content || m.reasoning || '';
      if (t.includes('{')) return t;
    } catch { /* next model */ }
  }
  throw new Error('no model for the search plan');
}
let WEB = { text: '' };
if (unread.length) {
  try { WEB = await research(unread.map((m) => '- ' + m.body).join('\n'), chat, { today }); console.log('web:', WEB.queries, WEB.sources.length, 'sources', WEB.log.join('; ')); }
  catch (e) { console.log('web search failed', e.message); }
}

const prompt = `You are the Pipeline & Co. executive team and its two specialist agents running the daily 9am standup (India). Date: ${today}.
COMPANY AND TEAM BRIEF:
${BRIEF}

WHAT THE TEAM ALREADY KNOWS (from Dave's Pipeline & Co. folder; INTERNAL sections never go to clients):
${d.knowledge || '(not synced yet)'}

FILES DAVE ATTACHED (newest first): ${files.length ? files.slice(0, 6).map((f) => `\n--- ${f.name}${f.note ? ' (note: ' + f.note + ')' : ''}\n${f.text ? f.text.slice(0, 8000) : '(no readable text)'}`).join('') : 'none'}

WHATSAPP FORWARDS FROM DAVE (his number +91 96114 42107 to the Pipeline number, oldest first; when he says 'read what I forwarded' it means these): ${(d.forwards || []).length ? d.forwards.slice(-15).map((f) => `\n[${f.time} ${f.from}] ${f.text}${f.file ? ' (file: ' + f.file + ')' : ''}${f.fileText ? '\n  FILE TEXT: ' + f.fileText.slice(0, 4000) : ''}`).join('') : 'none'}

AGENT CARDS NOW: ${JSON.stringify(team)}
ITEMS WAITING ON DAVE: ${JSON.stringify(open.map((u) => ({ id: u.id, agent: u.agent, title: u.title })))}
RECENT UPDATES (newest first, do not repeat these): ${JSON.stringify(ups.slice(0, 20).map((u) => ({ agent: u.agent, kind: u.kind, title: u.title, body: String(u.body || '').slice(0, 300) })))}
WEB RESULTS (searched live this run for Dave's messages; cite the URL of any fact you use): ${WEB.text || '(none this run)'}

DAVE'S UNREAD MESSAGES (answer every one): ${JSON.stringify(unread.map((m) => ({ id: m.id, to: m.to, body: m.body })))}

TASK: First answer each of Dave's messages as the right agent, doing the work in the body; use WEB RESULTS for current facts with their URLs, and never say you can't browse the web. ${ANSWER ? '' : 'Then each agent with a genuinely new, useful next step posts one update.'} ${ANSWER ? "This is an on-demand run from Start engine: only answer the messages; do not post a standup summary." : 'Always include one CEO update titled "9am standup" summarising in 3 to 5 lines what each agent is doing today and what is waiting on Dave.'} Only state current facts, prices or company details that WEB RESULTS, the knowledge or a file supports, with the source; otherwise say what was searched and that it is unverified. Never invent clients, results or prices. What you can't do from here: send emails or WhatsApp, load or start EVA, or edit files. (You can see WEB RESULTS searched for this run; you cannot open other pages.) Never say you are doing those; say "ready for Dave to run in Claude Code" instead. The DwellWell proposal is sent by Dave himself, never through EVA (EVA is only for cold outreach). You cannot edit board memory or any file: never claim you recorded something there. Older messages may already be handled: only flag something as waiting on Dave if ITEMS WAITING ON DAVE lists it.

Reply with JSON only:
{"updates":[{"agent":"ceo|cro|cmo|cfo|cto|coo|leads|research|sherlock","kind":"update|decision|lead|research|meeting","title":"max 90 chars; if needsDave it MUST be a yes/no question Dave can answer at a glance, naming the action and target, e.g. 'Send the v4 proposal to DwellWell today?' or 'Approve ₹12k/month for the Growth plan?'","body":"Fable verdict line, then markdown: a few **bold** labels, '- ' bullets (max 6, each under 12 words), and a small table (| col | col |) only when comparing 3+ items. Max ~60 words, no paragraphs; Dave hates long text","needsDave":false}],
"cards":[{"agent":"id","status":"idle|working|waiting|blocked","statusText":"2-3 words","focus":"one line"}],
"answered":["message ids"],"resolved":["waiting item ids now settled"],
"handoffs":[{"from":"agent id","task":"any task that needs the Mac mini: EVA (load, edit, pause, queue a batch for approval), files, Apollo, WhatsApp or email queued for approval, or the screen. Exact steps and what to report back. The agent then does it itself on the Mac mini (EVA bridge, files, Apollo, Hands (computer use on the Mac mini), which never sends, pays, signs in or deletes"}]}
At most 8 updates.`;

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
  d.updates[`u${now + i}-${u.agent}`] = { agent: u.agent, kind: KINDS.includes(u.kind) ? u.kind : 'update', title: (u.needsDave ? qT(String(u.title)) : String(u.title)).slice(0, 140), body: String(u.body || '').slice(0, 4000), ts: now + i, needsDave: !!u.needsDave, done: false, source: ANSWER ? 'engine' : 'standup' };
  d.team[u.agent].lastUpdate = now + i;
});
for (const c of out.cards || []) if (ids.has(c.agent)) Object.assign(d.team[c.agent], { status: ['idle', 'working', 'waiting', 'blocked'].includes(c.status) ? c.status : 'idle', statusText: String(c.statusText || '').slice(0, 40), focus: String(c.focus || '').slice(0, 200), lastUpdate: now });
for (const id of out.answered || []) if (d.inbox[id]) d.inbox[id].read = true;
for (const id of out.resolved || []) if (d.updates[id]?.needsDave) d.updates[id].done = true;
(out.handoffs || []).filter((h) => h && h.task).slice(0, 4).forEach((h, i) => { d.inbox[`m${now}h${i}`] = { to: (d.team[h.from] ? h.from : 'ceo'), body: `On the Mac mini: ${String(h.task).slice(0, 1500)}`, ts: now + i, read: false, mac: true }; });
await save();
console.log(`standup done with ${used}: ${(out.updates || []).length} updates`);
