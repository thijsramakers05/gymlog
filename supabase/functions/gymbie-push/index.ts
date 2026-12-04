// @ts-nocheck
// Gymbie: pushmeldingen versturen (Supabase Edge Function "gymbie-push").
// Instellen: Edge Functions → nieuwe functie "gymbie-push" → deze code → Deploy,
// en bij de functie-instellingen "Verify JWT" UIT (de planner in push.sql belt zonder login,
// maar met een geheime sleutel uit de database). Daarna één keer openen in de browser (GET):
// dan worden de VAPID-sleutels aangemaakt en in push_config bewaard.
import postgres from 'npm:postgres@3.4.5';

// ---- crypto ----
// Web Push volgens RFC 8291 (aes128gcm) en RFC 8292 (VAPID), alleen met WebCrypto.
const enc = new TextEncoder();

function b64u(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64u(str) {
  let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

async function generateVapid() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return { publicKey: b64u(pub), privateJwk: jwk };
}

// Authorization-header: "vapid t=<JWT>, k=<publieke sleutel>"
async function vapidAuth(endpoint, publicKey, privateJwk, subject) {
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 3600, sub: subject })));
  const jwk = { kty: privateJwk.kty, crv: privateJwk.crv, x: privateJwk.x, y: privateJwk.y, d: privateJwk.d };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + claims));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${publicKey}`;
}

// Versleutelt de melding voor één toestel. salt en asKeys alleen meegeven om te testen.
async function encryptPayload(p256dh, authSecret, plaintext, salt, asKeys) {
  const uaPub = unb64u(p256dh);
  const auth = unb64u(authSecret);
  salt = salt || crypto.getRandomValues(new Uint8Array(16));
  asKeys = asKeys || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeys.privateKey, 256));
  const prkKey = await hmac(auth, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(21 + asPub.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPub.length;
  header.set(asPub, 21);
  return concat(header, ct);
}

// ---- server ----
const sql = postgres(Deno.env.get('SUPABASE_DB_URL'), { prepare: false, max: 3, idle_timeout: 20 });

// Alleen naar bekende pushdiensten sturen (ook al controleert push_subscribe dit al)
const ALLOWED = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)(:443)?\//;
const URLS = { rest: '#/workout', pause: '#/workout', doom: '#/workout', test: '#/profile' };
// Reacties en kudos: per toestel aan/uit (push_subs.prefs) en mogen langer onderweg zijn
const SOCIAL = new Set(['comment', 'kudos']);
const HASH_OK = /^#\/[a-z]+(\/[A-Za-z0-9_-]{1,100}){0,4}$/;

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

let cfgCache = null;
async function getConfig() {
  if (cfgCache) return cfgCache;
  let [c] = await sql`select public_key, private_jwk, subject, cron_key from public.push_config where id = 1`;
  if (!c) throw new Error('push_config ontbreekt: voer eerst push.sql uit');
  if (!c.public_key) {
    const k = await generateVapid();
    await sql`update public.push_config set public_key = ${k.publicKey}, private_jwk = ${sql.json(k.privateJwk)} where id = 1 and public_key is null`;
    [c] = await sql`select public_key, private_jwk, subject, cron_key from public.push_config where id = 1`;
  }
  cfgCache = c;
  return c;
}

async function sendOne(cfg, s, payload, social) {
  if (!ALLOWED.test(s.endpoint)) {
    await sql`delete from public.push_subs where id = ${s.id}`;
    return 'gone';
  }
  try {
    const body = await encryptPayload(s.p256dh, s.auth, payload);
    const res = await fetch(s.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidAuth(s.endpoint, cfg.public_key, cfg.private_jwk, cfg.subject),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: social ? '86400' : '300',
        Urgency: social ? 'normal' : 'high',
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    if (res.status >= 200 && res.status < 300) {
      await sql`update public.push_subs set last_ok = now(), fails = 0 where id = ${s.id}`;
      return 'sent';
    }
    const txt = (await res.text().catch(() => '')).slice(0, 300);
    console.warn('push geweigerd', res.status, new URL(s.endpoint).host, txt);
    if (res.status === 404 || res.status === 410) {
      await sql`delete from public.push_subs where id = ${s.id}`;
      return 'gone';
    }
  } catch (e) {
    console.error('push fout', String((e && e.message) || e));
  }
  await sql`update public.push_subs set fails = fails + 1 where id = ${s.id}`;
  await sql`delete from public.push_subs where id = ${s.id} and fails >= 20`;
  return 'failed';
}

async function processDue(cfg) {
  const timers = await sql`select uid, kind, title, body from public.push_claim_due(200)`;
  const queued = await sql`select uid, kind, title, body, url from public.push_claim_queue(200)`;
  const due = [...timers, ...queued];
  const stats = { due: due.length, sent: 0, gone: 0, failed: 0 };
  await Promise.all(due.map(async (d) => {
    const social = SOCIAL.has(d.kind);
    const subs = social
      ? await sql`select id, endpoint, p256dh, auth from public.push_subs where user_id = ${d.uid} and coalesce((prefs ->> ${d.kind}::text)::boolean, true)`
      : await sql`select id, endpoint, p256dh, auth from public.push_subs where user_id = ${d.uid}`;
    const url = d.url && HASH_OK.test(d.url) ? d.url : URLS[d.kind] || '#/';
    const payload = enc.encode(JSON.stringify({ title: d.title, body: d.body, kind: d.kind, url }));
    for (const s of subs) stats[await sendOne(cfg, s, payload, social)]++;
  }));
  if (due.length) console.log('push', JSON.stringify(stats));
  return stats;
}

Deno.serve(async (req) => {
  try {
    if (req.method === 'GET') {
      const cfg = await getConfig();
      return json({ ok: true, publicKey: cfg.public_key });
    }
    if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    const cfg = await getConfig();
    if (!sameText(req.headers.get('x-gymbie-cron') || '', cfg.cron_key)) return json({ error: 'unauthorized' }, 401);
    return json(await processDue(cfg));
  } catch (e) {
    console.error(e);
    return json({ error: 'server error' }, 500);
  }
});
