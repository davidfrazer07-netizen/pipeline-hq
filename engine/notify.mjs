// Sends a phone/desktop push notification for every new agent update since the previous commit.
// Usage: node engine/notify.mjs <before-sha>. Secrets: HQ_PASSPHRASE, VAPID_PRIVATE_KEY.
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import webpush from 'web-push';
import { decryptJSON } from '../assets/crypto.js';

const PUB = 'BCRmsNxifI9a-g1Wr0JCvAmbm1r1SGe02bkxPyhne4xnyzyDNRYYivFd7NW34FoiEepkR2yw_yc6r1UoYqsvCKg';
const PASS = process.env.HQ_PASSPHRASE, PRIV = process.env.VAPID_PRIVATE_KEY;
if (!PASS || !PRIV) { console.log('notify: missing secrets'); process.exit(0); }
webpush.setVapidDetails('https://davidfrazer07-netizen.github.io/pipeline-hq/', PUB, PRIV);

const before = process.argv[2];
const now = await decryptJSON(JSON.parse(await readFile(new URL('../data/hq.enc.json', import.meta.url), 'utf8')), PASS);
let old = { updates: {} };
if (before && !/^0+$/.test(before)) {
  try { old = await decryptJSON(JSON.parse(execFileSync('git', ['show', `${before}:data/hq.enc.json`], { encoding: 'utf8' })), PASS); } catch { old = null; }
}
if (!old) { console.log('notify: no previous data, skipping'); process.exit(0); }
const fresh = Object.entries(now.updates || {}).filter(([id, u]) => !old.updates?.[id] && Date.now() - (u.ts || 0) < 6 * 3600e3)
  .sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
const subs = Object.entries(now.pushSubs || {});
console.log(`notify: ${fresh.length} new update(s), ${subs.length} device(s)`);
if (!fresh.length || !subs.length) process.exit(0);

const who = (a) => { const t = now.team?.[a]; return t ? `${t.name}${t.title ? ' · ' + t.title : ''}` : a; };
const msgs = fresh.length > 4
  ? [{ title: 'Pipeline HQ', body: `${fresh.length} new updates from ${[...new Set(fresh.map(([, u]) => now.team?.[u.agent]?.name || u.agent))].join(', ')}`, url: './', tag: 'hq-batch' }]
  : fresh.map(([id, u]) => ({ title: (u.needsDave ? 'Needs you · ' : '') + who(u.agent), body: String(u.title || '').slice(0, 140), url: `./?chat=${encodeURIComponent(u.agent)}&u=${encodeURIComponent(id)}`, tag: id }));

let gone = 0;
for (const [sid, sub] of subs) for (const m of msgs) {
  try { await webpush.sendNotification(sub, JSON.stringify(m), { TTL: 86400 }); }
  catch (e) { if (e.statusCode === 404 || e.statusCode === 410) { gone++; break; } console.log('notify: send failed', e.statusCode || e.message); }
}
console.log(`notify: sent ${msgs.length} to ${subs.length - gone} device(s)${gone ? `, ${gone} expired` : ''}`);
