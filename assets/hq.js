import { research } from './web.js?v=1797799564';
// Pipeline HQ data layer for GitHub Pages.
// The team's data lives encrypted in data/hq.enc.json in this repo (AES-256-GCM, same format as EVA).
// This module gives the dashboard the same small API it had on claude.ai:
//   db.collection(name).orderBy().limit().onSnapshot(cb)   db.doc('col/id').set(obj) / .update(obj)
//   sample.json(prompt)  → OpenRouter (free models first), key kept only in this browser
import { encryptJSON, decryptJSON } from './crypto.js?v=1798310935';

const OWNER = 'davidfrazer07-netizen', REPO = 'pipeline-hq', PATH = 'data/hq.enc.json';
const BASE = `https://api.github.com/repos/${OWNER}/${REPO}/contents/`;
const API = BASE + PATH;
const MAX_FILE = 15 * 1024 * 1024, MAX_TEXT = 30000;
const LS = 'hq.conn';
const POLL_MS = 20000, MAX_UPDATES = 400;
const $ = (id) => document.getElementById(id);

const conn = () => { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch { return null; } };
const saveConn = (c) => { try { localStorage.setItem(LS, JSON.stringify(c)); } catch { /* blocked */ } };

// ---------- GitHub file ----------
let data = { team: {}, updates: {}, inbox: {} }, sha = null, etag = null;
const listeners = new Set();
const b64ToText = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), (c) => c.charCodeAt(0)));
const textToB64 = (t) => { const b = new TextEncoder().encode(t); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };

async function gh(method, body, extra = {}) {
  const c = conn();
  const res = await fetch(API + (method === 'GET' ? `?ref=main&t=${Date.now()}` : ''), {
    method, cache: 'no-store',
    headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', ...extra, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

async function fetchData(force) {
  const res = await gh('GET', null, !force && etag ? { 'If-None-Match': etag } : {});
  if (res.status === 304) return false;
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error('GitHub refused the token. Check it has Contents read and write on pipeline-hq.'), { code: 'auth' });
  if (res.status === 404) { data = { team: {}, updates: {}, inbox: {} }; sha = null; return true; }
  if (!res.ok) throw new Error(`GitHub: ${res.status}`);
  const j = await res.json();
  // Over 1 MB GitHub leaves the content out of this answer: ask for the raw file instead.
  const text = j.content ? b64ToText(j.content) : await (await gh('GET', null, { Accept: 'application/vnd.github.raw' })).text();
  const box = JSON.parse(text);
  try { data = await decryptJSON(box, conn().passphrase); }
  catch { throw Object.assign(new Error('Wrong passphrase'), { code: 'pass' }); }
  data.team ||= {}; data.updates ||= {}; data.inbox ||= {};
  sha = j.sha; etag = res.headers.get('ETag'); keep(text);
  return true;
}

// Last copy, still encrypted, kept on this device so the dashboard opens at once.
const LS_BOX = 'hq.box';
function keep(text) { try { localStorage.setItem(LS_BOX, text); } catch { try { localStorage.removeItem(LS_BOX); } catch { /* */ } } }
async function fromDevice() {
  try { const t = localStorage.getItem(LS_BOX); if (!t) return false;
    const d = await decryptJSON(JSON.parse(t), conn().passphrase); if (!d.team) return false;
    d.updates ||= {}; d.inbox ||= {}; data = d; return true; } catch { return false; }
}

function emit() { for (const l of listeners) l(); }

// Writes are queued and saved together in one commit, then retried if someone else saved first.
let pending = [], flushTimer = null, flushing = null;
function queue(mutate) {
  return new Promise((resolve, reject) => {
    pending.push({ mutate, resolve, reject });
    // apply locally right away so the page responds instantly
    try { mutate(data); emit(); } catch { /* re-applied on flush */ }
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 250);
  });
}
async function flush() {
  if (flushing) { await flushing; }
  const batch = pending; pending = [];
  if (!batch.length) return;
  flushing = (async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fetchData(true);
        for (const b of batch) { try { b.mutate(data); b.err = null; } catch (e) { b.err = e; } }
        trim();
        const box = await encryptJSON(data, conn().passphrase);
        const text = JSON.stringify(box) + '\n';
        const res = await gh('PUT', { message: 'HQ: update', content: textToB64(text), sha: sha || undefined, branch: 'main' });
        if (res.status === 409 || res.status === 422) continue;
        if (!res.ok) throw new Error(`GitHub save failed (${res.status})`);
        const j = await res.json(); sha = j.content.sha; etag = null; keep(text);
        batch.forEach((b) => (b.err ? b.reject(b.err) : b.resolve())); emit(); return;
      } catch (e) { if (attempt === 4) { batch.forEach((b) => b.reject(e)); await fetchData(true).catch(() => {}); emit(); return; } }
    }
    batch.forEach((b) => b.reject(new Error('Could not save after 5 tries'))); emit();
  })();
  await flushing; flushing = null;
}
function trim() {
  const ids = Object.keys(data.updates).sort((a, b) => (data.updates[b].ts || 0) - (data.updates[a].ts || 0));
  for (const id of ids.slice(MAX_UPDATES)) if (!data.updates[id].needsDave || data.updates[id].done) delete data.updates[id];
}

// ---------- db API used by the dashboard ----------
const snapOf = (col) => ({
  docs: Object.entries(data[col] || {}).map(([id, v]) => ({ id, data: () => Object.freeze({ ...v }) })),
  metadata: { fromCache: false },
});
const db = {
  collection(col) {
    const q = { orderBy: () => q, limit: () => q, onSnapshot(cb, err) {
      const l = () => { try { cb(snapOf(col)); } catch (e) { console.log('[HQ]', e); } };
      listeners.add(l); l(); return () => listeners.delete(l);
    } };
    return q;
  },
  doc(path) {
    const [col, id] = path.split('/');
    return {
      set: (obj) => queue((d) => { d[col] ||= {}; d[col][id] = { ...obj }; }),
      update: (obj) => queue((d) => { if (!d[col]?.[id]) throw new Error('Not found'); d[col][id] = { ...d[col][id], ...obj }; }),
    };
  },
};

// ---------- Attached files ----------
// Each file is encrypted with the passphrase and saved as data/files/<id>.enc.json.
// Its readable text (documents, PDFs, spreadsheets as CSV) is kept with the file list so the team can read it.
const TEXTY = /\.(txt|md|csv|tsv|json|html?|xml|ya?ml|log)$/i;
async function pdfText(buf) {
  const v = '4.10.38', pdfjs = await import(`https://cdn.jsdelivr.net/npm/pdfjs-dist@${v}/build/pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${v}/build/pdf.worker.min.mjs`;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  let out = '';
  for (let i = 1; i <= doc.numPages && out.length < MAX_TEXT; i++) {
    const page = await doc.getPage(i);
    out += (await page.getTextContent()).items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join('') + '\n\n';
  }
  return out;
}
async function extractText(file, buf) {
  try {
    if (TEXTY.test(file.name) || /^text\//.test(file.type)) return new TextDecoder().decode(buf);
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return await pdfText(buf);
  } catch (e) { console.log('[HQ] could not read text from', file.name, e); }
  return '';
}
const bufToB64 = (buf) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
async function putFile(path, text, message) {
  const c = conn();
  const res = await fetch(BASE + path, { method: 'PUT', headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, content: textToB64(text), branch: 'main' }) });
  if (!res.ok) throw new Error(`GitHub upload failed (${res.status})`);
}
const files = {
  async add(file, { to = 'all', note = '' } = {}) {
    if (file.size > MAX_FILE) throw new Error(`${file.name} is over 15 MB`);
    const buf = await file.arrayBuffer();
    const id = 'f' + Date.now() + Math.random().toString(36).slice(2, 6);
    const text = (await extractText(file, buf)).replace(/\u0000/g, '').trim();
    const box = await encryptJSON({ name: file.name, type: file.type, b64: bufToB64(buf) }, conn().passphrase);
    await putFile(`data/files/${id}.enc.json`, JSON.stringify(box), `HQ: attach file`);
    await queue((d) => { d.files ||= {}; d.files[id] = { name: file.name, type: file.type || '', size: file.size, ts: Date.now(), to, note, text: text.slice(0, MAX_TEXT), textCut: text.length > MAX_TEXT }; });
    return { id, readable: !!text };
  },
  async open(id) {
    const c = conn();
    const res = await fetch(`${BASE}data/files/${id}.enc.json?ref=main`, { headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github.raw' } });
    if (!res.ok) throw new Error(`GitHub: ${res.status}`);
    const f = await decryptJSON(JSON.parse(await res.text()), c.passphrase);
    const bytes = Uint8Array.from(atob(f.b64), (ch) => ch.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: f.type || 'application/octet-stream' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: f.name, target: '_blank', rel: 'noopener' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  },
  remove: (id) => queue((d) => { if (d.files?.[id]) d.files[id].removed = true; }),
};
// What the team already knows (synced from Dave's Pipeline & Co. folder by Claude Code) and attached files' text.
const kb = () => ({ knowledge: data.knowledge || '', forwards: data.forwards || [], prospects: data.prospects || [], pains: data.pains || [], prospectsAt: data.prospectsAt || 0, files: Object.entries(data.files || {}).filter(([, f]) => !f.removed).map(([id, f]) => ({ id, ...f })).sort((a, b) => b.ts - a.ts) });

// ---------- Start engine via OpenRouter (free models only) ----------
// Only ids ending in ":free" (plus OpenRouter's own free router) are ever called, so a $0 key limit is never hit.
// Free models are often busy, so each run tries several in turn and remembers the one that answered.
const PREFERRED = ['z-ai/glm', 'nvidia/nemotron-3-ultra', 'google/gemma-4-31b', 'nvidia/nemotron-3.5-super', 'prime-intellect/', 'google/gemma', 'deepseek/', 'qwen/', 'meta-llama/', 'mistralai/', 'nvidia/'];
const SKIP = /lyria|toolcall|lfm-|nano|1\.7b|3b-|vl-mini/i;
const LS_MODEL = 'hq.model';
async function freeModels() {
  const res = await fetch('https://openrouter.ai/api/v1/models');
  const all = (await res.json()).data || [];
  const free = all.filter((m) => m.id.endsWith(':free') && !m.id.startsWith('~') && !SKIP.test(m.id) && (m.context_length || 0) >= 32000 && Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0).map((m) => m.id);
  const ordered = [...PREFERRED.flatMap((p) => free.filter((id) => id.startsWith(p) || id.startsWith('~' + p))), ...free];
  let last = null; try { const r = JSON.parse(localStorage.getItem(LS_MODEL) || 'null'); if (r && Date.now() - r.at < 3600000 && free.includes(r.id)) last = r.id; } catch { /* */ }
  return [...new Set([last, ...ordered].filter(Boolean))].slice(0, 5);
}
const parseJSON = (t) => { const s = String(t || ''); const a = s.indexOf('{'), b = s.lastIndexOf('}'); return JSON.parse(s.slice(a, b + 1)); };
async function ask(prompt, opts = {}) {
  const c = conn();
  if (!c?.orKey) throw Object.assign(new Error('Add your OpenRouter key in Settings to use the engine.'), { code: 'not_granted' });
  let lastErr = null;
  for (const model of await freeModels()) {
    if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    let res;
    try {
      res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', signal: opts.signal,
        headers: { Authorization: `Bearer ${c.orKey}`, 'Content-Type': 'application/json', 'X-Title': 'Pipeline HQ' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.4, max_tokens: 8000, reasoning: { effort: 'low' } }),
      });
    } catch (e) { if (e.name === 'AbortError') throw e; lastErr = e; continue; }
    const j = await res.json().catch(() => ({}));
    const msg = String(j?.error?.message || '');
    if (res.status === 401) throw Object.assign(new Error('OpenRouter refused the key. Check it in Settings.'), { code: 'bad_key' });
    if (/per-day|daily/i.test(msg)) throw Object.assign(new Error(msg), { code: 'daily_limit' });
    const m0 = j?.choices?.[0]?.message || {}; const text = (opts.json && !String(m0.content || '').includes('{') ? m0.reasoning : m0.content) || m0.content || '';
    if (!res.ok || !text) { console.log('[HQ] model skipped', model, res.status, msg.slice(0, 120)); lastErr = Object.assign(new Error(msg || `OpenRouter ${res.status}`), { code: res.status === 429 ? 'rate_limited' : 'model_failed' }); continue; }
    if (opts.json) { try { const out = parseJSON(text); remember(j.model || model); return { out, model }; } catch { console.log('[HQ] model gave no JSON', model); lastErr = Object.assign(new Error('bad JSON'), { code: 'model_failed' }); continue; } }
    remember(j.model || model);
    return { text, model };
  }
  throw lastErr || new Error('No free model answered');
}
function remember(id) { if (id && id !== 'openrouter/free') try { localStorage.setItem(LS_MODEL, JSON.stringify({ id, at: Date.now() })); } catch { /* */ } }
const sample = Object.assign((p, o) => ask(p, o), {
  json: async (p, o) => (await ask(p, { ...o, json: true })).out,
  limits: async () => ({ webSearch: true }),
  research: (questions, o = {}) => research(questions, async (p) => (await ask(p, { signal: o.signal })).text, o),
  // Hand Dave's messages to the GitHub runner, which can search the web. False if the token lacks Actions permission.
  cloud: async () => {
    const r = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/answer.yml/dispatches`, {
      method: 'POST', headers: { Authorization: `Bearer ${conn().token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main' }) });
    if (r.status !== 204) console.log('[HQ] cloud engine not available', r.status);
    return r.status === 204;
  },
  // Pull the latest data now and redraw.
  refresh: async () => { try { if (await fetchData(true)) emit(); } catch (e) { console.log('[HQ] refresh', e); } },
});

// ---------- login / settings ----------
function showLogin(msg) {
  const c = conn() || {};
  $('login').hidden = false;
  $('lg-token').value = c.token || ''; $('lg-pass').value = c.passphrase || ''; $('lg-or').value = c.orKey || '';
  $('lg-msg').textContent = msg || '';
}
$('settings').addEventListener('click', () => showLogin(''));
$('lg-cancel').addEventListener('click', () => { if (conn()?.token) $('login').hidden = true; });
$('lg-out').addEventListener('click', () => { try { localStorage.removeItem(LS); localStorage.removeItem(LS_BOX); } catch { /* */ } location.reload(); });
$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const was = conn();
  saveConn({ token: $('lg-token').value.trim(), passphrase: $('lg-pass').value, orKey: $('lg-or').value.trim() });
  $('lg-msg').textContent = 'Checking…';
  try { etag = null; await fetchData(true); $('login').hidden = true; if (!started) start(); else emit(); }
  catch (err) { if (was) saveConn(was); $('lg-msg').textContent = err.message; }
});

// Self-update: home-screen apps on iPhone keep old pages, so check for a newer build and reload into it.
const BUILD = document.querySelector('meta[name="hq-build"]')?.content || '';
async function checkBuild() {
  try {
    const html = await (await fetch(`./?build=${Date.now()}`, { cache: 'no-store' })).text();
    const live = (html.match(/name="hq-build" content="(\d+)"/) || [])[1];
    if (live && BUILD && live !== BUILD && !sessionStorage.getItem('hq.reloaded.' + live)) {
      sessionStorage.setItem('hq.reloaded.' + live, '1');
      location.replace(location.pathname + '?v=' + live);
    }
  } catch { /* offline */ }
}
checkBuild();
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkBuild(); });
setInterval(checkBuild, 300000);

let started = false;
async function start() {
  started = true;
  window.__hqResolve({ db, sample, files, kb });
  const tick = async () => {
    if (document.hidden || flushing || pending.length) return;   // never let a refresh undo what Dave just tapped
    try { if (await fetchData(false)) emit(); document.body.classList.remove('stale'); }
    catch (e) { if (e.code === 'auth' || e.code === 'pass') showLogin(e.message); document.body.classList.add('stale'); }
  };
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  setInterval(tick, POLL_MS);
  document.addEventListener('visibilitychange', tick);
}

(async () => {
  if (!conn()?.token) return showLogin('');
  if (await fromDevice()) {
    start();
    try { if (!flushing && !pending.length && await fetchData(true)) emit(); }
    catch (e) { if (e.code === 'auth' || e.code === 'pass') showLogin(e.message); document.body.classList.add('stale'); }
    return;
  }
  try { await fetchData(true); start(); }
  catch (e) { showLogin(e.message); }
})();
