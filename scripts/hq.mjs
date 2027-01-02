// Pipeline HQ bridge for Claude Code runs on this Mac. Reads and writes data/hq.enc.json in the pipeline-hq repo.
//   node hq.mjs inbox                       unread messages from Dave (JSON)
//   node hq.mjs show                        team cards and open "needs Dave" items (JSON)
//   node hq.mjs post '<json array>'         add updates: [{agent, kind, title, body, needsDave}]
//   node hq.mjs card <agent> '<json>'       update a card: {status, statusText, focus}
//   node hq.mjs board <updateId> '<json>'   add the Board's advice to a card: {lean, call, score, risk, summary, seats}
//   node hq.mjs read <msgId> [...]          mark messages answered
//   node hq.mjs done <updateId> [...]       mark "needs Dave" items done
//   node hq.mjs knowledge                   sync ~/Projects/pipeline-cxo/KNOWLEDGE.md into HQ (encrypted)
//   node hq.mjs files                       list files Dave attached (id, name, to, note)
//   node hq.mjs file <id>                   decrypt a file to ~/Projects/pipeline-cxo/files/ and print its path
//   node hq.mjs attach <path> [agent]       attach a local file (encrypted) so the dashboard and engine see it
//   node hq.mjs seed <team> <updates> <inbox>  one-off import of claude.ai exports
// Run: ELECTRON_RUN_AS_NODE=1 "/Applications/Visual Studio Code.app/Contents/MacOS/Code" ~/Projects/pipeline-hq/scripts/hq.mjs <cmd>
// Passphrase: macOS Keychain item "eva-passphrase" (HQ uses the EVA passphrase). Never printed.
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, rmdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encryptJSON, decryptJSON } from '../assets/crypto.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const FILE = `${REPO}data/hq.enc.json`;
const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// One HQ command at a time on this Mac (27 Dec 2026). The runner, HQ Lite and Claude all use this folder; two git syncs at once
// failed with "Cannot rebase onto multiple branches" and lost messages. Others wait here; a lock left by a crash expires.
const LOCK = `${REPO}.git/hq-command.lock`;
{
  const t0 = Date.now(); let mine = false;
  while (!mine) {
    try { mkdirSync(LOCK); mine = true; }
    catch (e) {
      if (e.code !== 'EEXIST') break;   // no .git folder here: nothing to protect
      try { if (Date.now() - statSync(LOCK).mtimeMs > 90000) { rmdirSync(LOCK); continue; } } catch { continue; }
      if (Date.now() - t0 > 100000) { console.error('Error: HQ is busy, try again'); process.exit(1); }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120 + Math.random() * 180);
    }
  }
  if (mine) { process.on('exit', () => { try { rmdirSync(LOCK); } catch { /* gone */ } }); for (const x of ['SIGINT', 'SIGTERM']) process.on(x, () => process.exit(1)); }
}
const out = (o) => console.log(JSON.stringify(o, null, 2));
const die = (m) => { console.error('Error: ' + m); process.exit(1); };
const PASS = process.env.HQ_PASSPHRASE || (() => {
  try { return execFileSync('security', ['find-generic-password', '-s', 'eva-passphrase', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { die('Passphrase not in Keychain (item eva-passphrase)'); }
})();
const AGENTS = ['ceo', 'cro', 'cmo', 'cfo', 'cto', 'coo', 'leads', 'research', 'sherlock', 'board'];   // board = the Roast Room council, advice only (2 Jan 2027)
const KINDS = ['update', 'decision', 'lead', 'research', 'meeting'];
const load = async () => existsSync(FILE) ? decryptJSON(JSON.parse(await readFile(FILE, 'utf8')), PASS) : { team: {}, updates: {}, inbox: {} };
const hasRemote = () => { try { return !!git('remote'); } catch { return false; } };

async function change(message, mutate) {
  for (let i = 0; i < 4; i++) {
    if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main');
    const d = await load();
    const r = await mutate(d);
    await writeFile(FILE, JSON.stringify(await encryptJSON(d, PASS)) + '\n');
    git('add', 'data/hq.enc.json');
    git('commit', '-q', '-m', message);
    if (!hasRemote()) return r;
    try { git('push', '-q', 'origin', 'main'); return r; } catch { git('reset', '-q', '--hard', 'origin/main'); }
  }
  die('Could not push after 4 tries');
}

// A daily job an agent proposes (28 Dec 2026). The card is written here from the job itself, so what Dave reads is exactly what gets installed.
const JOB_NAME = /^[a-z][a-z0-9-]{2,23}$/;
function jobCard(o) {
  if (!JOB_NAME.test(o.name || '')) die('job name: 3-24 small letters, numbers or dashes');
  if (['brief', 'learn', 'post'].includes(o.name)) die('brief, learn and post are built-in jobs; ask Dave in words to change them');
  if (o.type === 'job-remove') return { title: `Stop the daily job "${o.name}"?`, body: `**Why:** ${String(o.why || '').slice(0, 300)}\n\nApprove stops it. Nothing else changes.` };
  const h = Number(o.hour);
  if (!Number.isInteger(h) || h < 6 || h > 21) die('job hour: a whole number from 6 to 21');
  const text = String(o.prompt || '').trim();
  if (text.length < 40 || text.length > 3000) die('job instructions: 40 to 3000 characters');
  if (/\]\(|[\u0000-\u0008\u000b-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069]/.test(text)) die('job instructions: plain text only, no hidden links or characters');
  const at = h < 12 ? `${h}am` : h === 12 ? '12 noon' : `${h - 12}pm`;
  return { title: `Run "${o.name}" every day at ${at}?`, body: `**Why:** ${String(o.why || '').slice(0, 300)}\n\n- Runs on the Mac mini every day at ${at}, up to 30 minutes.\n- Uses your Claude allowance (Sonnet).\n- Sending or posting still needs your OK each time.\n\n**Exact instructions that will be installed**\n\n${text}` };
}
const jobOf = (outbox) => { try { const o = JSON.parse(outbox); return ['job', 'job-remove'].includes(o.type) ? o : null; } catch { return null; } };

const [cmd, ...args] = process.argv.slice(2);
// Approvals are Dave's. Claude sessions (every agent) carry CLAUDECODE, so they can never approve, reject or rewrite HQ data.
if (process.env.CLAUDECODE && ['decide', 'seed'].includes(cmd)) die(`"${cmd}" is for Dave only (dashboard buttons)`);
if (cmd === 'inbox') { if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main'); const d = await load(); out(Object.entries(d.inbox).filter(([, m]) => !m.read).map(([id, m]) => ({ id, ...m })).sort((a, b) => a.ts - b.ts)); }
else if (cmd === 'show') { if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main'); const d = await load(); out({ team: d.team, needsDave: Object.entries(d.updates).filter(([, u]) => u.needsDave && !u.done).map(([id, u]) => ({ id, agent: u.agent, title: u.title })) }); }
else if (cmd === 'dump') {
  // Everything the lite (no-JS) HQ needs, without file contents. Usage: dump
  if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main'); const d = await load();
  out({ team: d.team || {}, updates: d.updates || {}, inbox: d.inbox || {}, prospects: d.prospects || {} });
}
else if (cmd === 'decide') {
  // Approve or reject a "needs Dave" item, the same way the dashboard buttons do. Usage: decide <updateId> approved|rejected ["note"]
  const [id, act, note = ''] = args;
  if (!['approved', 'rejected'].includes(act)) throw new Error('usage: decide <updateId> approved|rejected ["note"]');
  out(await change(`HQ: ${act} ${id}`, (d) => {
    const u = d.updates[id]; if (!u) throw new Error('No such item');
    const verb = act === 'approved' ? 'APPROVED' : 'REJECTED', ts = Date.now();
    d.inbox['m' + ts] = { to: AGENTS.includes(u.agent) ? u.agent : 'ceo', ts, read: false,
      body: `Dave's decision: ${verb} "${u.title}".${note ? " Dave's note: " + note : ''} ${jobOf(u.outbox) ? 'The Mac mini does this by itself; do nothing, just note it.' : act === 'approved' ? 'Go ahead and do it; post the result.' : 'Do not proceed. Suggest an alternative if useful.'} Note the decision in your update.` };
    Object.assign(u, { done: true, decision: act, decisionNote: note, decidedAt: ts });
    return { id, decision: act };
  }));
}
else if (cmd === 'knowledge') {
  const src = args[0] || `${process.env.HOME}/Projects/pipeline-cxo/KNOWLEDGE.md`;
  const text = await readFile(src, 'utf8');
  out(await change('HQ: sync team knowledge', (d) => { d.knowledge = text; d.knowledgeAt = Date.now(); return { synced: src, chars: text.length }; }));
}
else if (cmd === 'files') { if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main'); const d = await load(); out(Object.entries(d.files || {}).filter(([, f]) => !f.removed).map(([id, f]) => ({ id, name: f.name, to: f.to, note: f.note, size: f.size, readable: !!f.text, ts: new Date(f.ts).toISOString() }))); }
else if (cmd === 'file') {
  if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main');
  const id = args[0]; if (!/^f[\w]+$/.test(id || '')) die('Give a file id from "files"');
  const f = await decryptJSON(JSON.parse(await readFile(`${REPO}data/files/${id}.enc.json`, 'utf8')), PASS);
  const dir = `${process.env.HOME}/Projects/pipeline-cxo/files`, dest = `${dir}/${id}-${f.name.replace(/[\/\\:]/g, '_')}`;
  execFileSync('mkdir', ['-p', dir]); await writeFile(dest, Buffer.from(f.b64, 'base64'));
  out({ path: dest });
}
else if (cmd === 'attach') {
  const src = args[0]; if (!src || !existsSync(src)) die('File not found');
  const to = AGENTS.includes(args[1]) ? args[1] : 'all';
  const buf = await readFile(src), name = src.split('/').pop();
  const id = 'f' + Date.now() + Math.random().toString(36).slice(2, 6);
  const text = /\.(txt|md|csv|tsv|json|html?)$/i.test(name) ? buf.toString('utf8').slice(0, 30000) : '';
  execFileSync('mkdir', ['-p', `${REPO}data/files`]);
  await writeFile(`${REPO}data/files/${id}.enc.json`, JSON.stringify(await encryptJSON({ name, type: '', b64: buf.toString('base64') }, PASS)));
  git('add', `data/files/${id}.enc.json`);
  out(await change('HQ: attach file', (d) => { d.files ||= {}; d.files[id] = { name, type: '', size: buf.length, ts: Date.now(), to, note: args.slice(2).join(' '), text }; return { id }; }));
}
else if (cmd === 'ask') {
  // Put a message in the team inbox, as if sent from the dashboard. Usage: ask <agent|all> "<text>"
  const to = AGENTS.includes(args[0]) ? args[0] : 'all', body = String(args[1] || '').trim();
  const mac = args[2] === '--mac';
  if (!body) throw new Error('usage: ask <agent|all> "text"');
  out(await change('HQ: message to the team', (d) => { const id = 'm' + Date.now(); d.inbox[id] = { to, body, ts: Date.now(), read: false, ...(mac ? { mac: true } : {}) }; return { id }; }));
}
else if (cmd === 'outbox') {
  // Sends waiting on Dave: decided ones come back with decision approved/rejected.
  if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main');
  const d = await load();
  out(Object.entries(d.updates).filter(([, u]) => u.outbox && !u.outboxDone).map(([id, u]) => ({ id, agent: u.agent, outbox: u.outbox, decision: u.decision || null, note: u.decisionNote || '', ...(jobOf(u.outbox) ? { cardMatches: jobCard(jobOf(u.outbox)).body === u.body } : {}) })));
}
else if (cmd === 'outbox-done') {
  const [id, result] = args;
  out(await change('HQ: send result', (d) => { if (!d.updates[id]) die('no such update'); d.updates[id].outboxDone = Date.now(); d.updates[id].outboxResult = String(result || '').slice(0, 300); return { id }; }));
}
else if (cmd === 'outbox-retry') {
  // Retry a send Dave already approved that failed for a technical reason (same message, same recipient).
  const [id] = args;
  out(await change('HQ: retry send', (d) => { const u = d.updates[id]; if (!u?.outbox || u.decision !== 'approved') die('not an approved send'); delete u.outboxDone; delete u.outboxResult; return { id }; }));
}
else if (cmd === 'forwards') {
  // Sync what Dave forwarded on WhatsApp (from the Mac mini reader) so every engine can read it.
  const src = args[0] || `${process.env.HOME}/Projects/pipeline-cxo/wa/forwards.jsonl`;
  const all = (await readFile(src, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const { execFileSync } = await import('node:child_process');
  const doctext = `${process.env.HOME}/Projects/pipeline-cxo/bin/doctext`;
  const readDoc = (f) => { try { return execFileSync(doctext, [f], { encoding: 'utf8', timeout: 120000, maxBuffer: 8e6 }).trim().slice(0, 6000); } catch { return ''; } };
  const last = all.filter((m) => m.type !== 10 && m.type !== 6).slice(-40).map((m) => ({ id: m.id, from: m.from, time: m.time, kind: m.kind || 'text', text: String(m.text || m.caption || '').slice(0, 3000),
    file: m.file && m.file.startsWith('/') ? m.file.split('/').pop() : (m.file || ''),
    fileText: m.file && /\.(pdf|jpe?g|png|heic)$/i.test(m.file) && m.file.startsWith('/') ? readDoc(m.file) : '' }));
  out(await change('HQ: WhatsApp forwards', (d) => { d.forwards = last; d.forwardsAt = Date.now(); return { forwards: last.length }; }));
}
else if (cmd === 'prospects') {
  // Compact copy of the Mac mini prospect database (bin/prospects sync) for the dashboard and engines.
  const data = JSON.parse(await readFile(args[0], 'utf8'));
  out(await change('HQ: prospects', (d) => { d.prospects = data.prospects || []; d.pains = data.pains || []; d.prospectsAt = Date.now(); return { prospects: d.prospects.length }; }));
}
else if (cmd === 'signals') {
  // Sherlock's news signals on known prospects; the Mac runner merges them into the prospect database, then clears them.
  if (args[0] === 'clear') out(await change('HQ: signals merged', (d) => { const n = (d.prospectSignals || []).length; d.prospectSignals = []; return { cleared: n }; }));
  else { if (hasRemote()) git('pull', '--rebase', '-q', 'origin', 'main'); const d = await load(); out(d.prospectSignals || []); }
}
else if (cmd === 'post') {
  const list = [].concat(JSON.parse(args[0] || '[]'));
  out(await change(`HQ: ${list.length} update(s)`, (d) => {
    const now = Date.now(); const ids = [];
    list.forEach((u, i) => {
      if (!AGENTS.includes(u.agent) || !u.title) return;
      const job = jobOf(u.outbox); if (job) Object.assign(u, jobCard(job), { kind: 'decision' });
      const id = `u${now + i}-${u.agent}`; ids.push(id);
      d.updates[id] = { agent: u.agent, kind: KINDS.includes(u.kind) ? u.kind : 'update', title: String(u.title).slice(0, 140), body: String(u.body || '').slice(0, 4000), ts: now + i, needsDave: !!u.needsDave, done: false, source: u.source || 'claude-code', ...(u.outbox ? { outbox: String(u.outbox), needsDave: !(() => { try { const o = JSON.parse(u.outbox); return o.auto && o.type === 'wa' && o.phone === '919611442107'; } catch { return false; } })() } : {}) };
      if (d.updates[id].needsDave && !/\?/.test(d.updates[id].title)) d.updates[id].title = ('Approve: ' + d.updates[id].title.replace(/[.!:;\s]+$/, '') + '?').slice(0, 140);
      if (d.team[u.agent]) d.team[u.agent].lastUpdate = now + i;
    });
    return { posted: ids };
  }));
}
else if (cmd === 'card') {
  const [agent, json] = args; if (!AGENTS.includes(agent)) die('unknown agent');
  out(await change(`HQ: card ${agent}`, (d) => { const c = JSON.parse(json || '{}'); d.team[agent] = { ...d.team[agent], ...['status', 'statusText', 'focus', 'kind', 'lane', 'name', 'title', 'order'].reduce((o, k) => (c[k] != null ? { ...o, [k]: String(c[k]) } : o), {}), lastUpdate: Date.now() }; return d.team[agent]; }));
}
else if (cmd === 'board') {
  // The Board (Roast Room) adds its advice to a card. Advice only: it can never approve, reject, close or send (Dave, 2 Jan 2027).
  const [id, json] = args; const b = JSON.parse(json || '{}');
  const lean = ['yes', 'no', 'change'].includes(b.lean) ? b.lean : 'change';
  const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
  out(await change(`HQ: board on ${id}`, (d) => { const u = d.updates[id]; if (!u) die('no such card'); u.board = { lean, call: clip(b.call, 160), score: clip(b.score, 40), risk: clip(b.risk, 240), summary: clip(b.summary, 500), seats: clip(b.seats, 120), mode: clip(b.mode || 'quick', 10), ts: Date.now() }; return { id, board: u.board }; }));
}
else if (cmd === 'uncard') {
  const [id, to = 'ceo'] = args; if (!id || AGENTS.includes(id)) die('usage: uncard <old agent id> [move inbox to]');
  out(await change(`HQ: remove card ${id}`, (d) => { delete d.team[id]; let moved = 0; for (const m of Object.values(d.inbox)) if (m.to === id) { m.to = to; moved++; } return { removed: id, movedInbox: moved }; }));
}
else if (cmd === 'read' || cmd === 'done') {
  out(await change(`HQ: ${cmd} ${args.length}`, (d) => { const col = cmd === 'read' ? 'inbox' : 'updates', k = cmd === 'read' ? 'read' : 'done'; const hit = []; for (const id of args) if (d[col][id]) { d[col][id][k] = true; hit.push(id); } return { [k]: hit }; }));
}
else if (cmd === 'seed') {
  const parse = async (f) => Object.fromEntries((await readFile(f, 'utf8')).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((x) => x.id && x.data).map((x) => [x.id, x.data]));
  const [t, u, m] = args;
  out(await change('HQ: import from claude.ai dashboard', async (d) => { d.team = await parse(t); d.updates = await parse(u); d.inbox = await parse(m); return { team: Object.keys(d.team).length, updates: Object.keys(d.updates).length, inbox: Object.keys(d.inbox).length }; }));
}
else die('commands: inbox | show | post | card | read | done | seed');
