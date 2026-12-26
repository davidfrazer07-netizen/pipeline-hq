// AES-256-GCM with a PBKDF2 key. Shared by the dashboard (browser) and the engine (Node 20+).
// Format on disk: { v, kdf, iter, salt, iv, ct } with base64 fields. z:"gzip" = compressed before encrypting (27 Dec 2026).

const ITERATIONS = 310000;
const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function fromB64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

async function deriveKey(passphrase, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptJSON(data, passphrase) {
  if (!passphrase) throw new Error('Passphrase required');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  let body = enc.encode(JSON.stringify(data)), z;
  // Starts 30 minutes after release, so dashboards still open on the old code have reloaded and can read it.
  if (Date.now() > 1798312855533 && typeof CompressionStream !== 'undefined') { body = await pipe(body, new CompressionStream('gzip')); z = 'gzip'; }
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, body));
  return { v: 1, ...(z ? { z } : {}), kdf: 'PBKDF2-SHA256', iter: ITERATIONS, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptJSON(box, passphrase) {
  if (!box || box.v !== 1) throw new Error('Unknown file format');
  const key = await deriveKey(passphrase, fromB64(box.salt), box.iter);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct));
  } catch {
    throw new Error('Wrong passphrase');
  }
  if (box.z === 'gzip') plain = await pipe(plain, new DecompressionStream('gzip'));
  return JSON.parse(dec.decode(plain));
}

export function randomId(bytes = 8) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Folder name of the no-JavaScript snapshot: an HMAC of the passphrase, so the link can't be
 * guessed and needs no extra secret. The dashboard and the build step derive the same value.
 */
export async function liteSlug(passphrase) {
  const key = await crypto.subtle.importKey('raw', enc.encode(passphrase), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('eva-lite-v1')));
  return Array.from(sig.subarray(0, 12), (x) => x.toString(16).padStart(2, '0')).join('');
}

export const b64 = { toB64, fromB64 };
