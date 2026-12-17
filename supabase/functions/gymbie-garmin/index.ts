// Gymbie ↔ Garmin (1.20.0)
// Doorgeefluik naar Garmin's Personal API (https://personal.connectapi.garmin.com), omdat Garmin geen
// verzoeken rechtstreeks uit de browser toestaat (CORS).
// - Bewaart NIETS: de persoonlijke API-sleutel staat op het toestel van de gebruiker en komt alleen mee
//   om bij Garmin een toegangstoken (24 uur) op te halen. Niet loggen, niet opslaan.
// - Alleen voor ingelogde Gymbie-gebruikers (de functie controleert het Supabase-token zelf).
// - Alleen lezen (GET) op een vaste lijst paden.
// Instelling in het dashboard: "Verify JWT" UIT (anders blokkeert de preflight-aanvraag van de browser).

const GARMIN = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const ACTIVITIES = '/activitylist-service/activities/search/activities';
const ORIGINS = [
  'https://gymbie.github.io',
  'https://thijsramakers05.github.io',
  'http://localhost:8765',
  'http://localhost:8766',
];
const DAY = '\\d{4}-\\d{2}-\\d{2}';
const PATHS = [
  new RegExp('^' + ACTIVITIES + '$'),
  new RegExp(`^/hrv-service/hrv/daily/${DAY}/${DAY}$`),
  /^\/usersummary-service\/v2\/dailysummaries$/,
  /^\/userprofile-service\/userprofile\/settings$/,
];
const QUERY_KEYS = new Set(['start', 'limit', 'startDate', 'endDate']);

const UA = 'Gymbie/1.20 (+https://gymbie.github.io)';

// Logregel voor het dashboard: alleen status en het begin van een foutmelding. Nooit de sleutel of het token
// (lange reeksen letters/cijfers worden weggepoetst).
function note(what: Record<string, unknown>, body?: string) {
  const clip = body ? body.slice(0, 300).replace(/[A-Za-z0-9_\-.+/=]{32,}/g, '…') : undefined;
  console.log(JSON.stringify({ ...what, ...(clip !== undefined ? { body: clip } : {}) }));
}

// ---------- Verbinding met Garmin ----------
// Garmin gaf op het token-verzoek vanaf deze server fout 500 (leeg), terwijl dezelfde sleutel vanaf een gewone
// pc (HTTP/1.1, alleen IPv4, ook met onze User-Agent) wel werkte (2026-12-17). Daarom: zelf een HTTP/1.1-verzoek
// over een eigen TLS-verbinding, eerst bewust via IPv4, en alleen bij een fout nog de andere wegen.
type GRes = { status: number; text: string; type: string | null; via: string };
const HOST = 'personal.connectapi.garmin.com';
const enc = new TextEncoder();

function indexOfSeq(a: Uint8Array, seq: number[], from = 0): number {
  outer: for (let i = from; i <= a.length - seq.length; i++) {
    for (let j = 0; j < seq.length; j++) if (a[i + j] !== seq[j]) continue outer;
    return i;
  }
  return -1;
}

// Chunked transfer-encoding uitpakken
function dechunk(body: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let pos = 0;
  while (pos < body.length) {
    const eol = indexOfSeq(body, [13, 10], pos);
    if (eol < 0) break;
    const size = parseInt(new TextDecoder().decode(body.slice(pos, eol)).split(';')[0].trim(), 16);
    if (!size) break;
    parts.push(body.slice(eol + 2, eol + 2 + size));
    pos = eol + 2 + size + 2;
  }
  const outArr = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { outArr.set(p, o); o += p.length; }
  return outArr;
}

// Een IPv4-adres van Garmin (gecachet). Garmin is ook via IPv6 bereikbaar; vanaf een gewone pc (alleen IPv4)
// werkt een geldige sleutel wel, vanaf deze server niet. Daarom eerst bewust via IPv4.
let ip4Cache: { ip: string; at: number } | null = null;
async function ipv4(): Promise<string | null> {
  if (ip4Cache && Date.now() - ip4Cache.at < 10 * 60 * 1000) return ip4Cache.ip;
  let ip: string | null = null;
  try {
    const a = await Deno.resolveDns(HOST, 'A');
    ip = a.find((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d)) || null;
  } catch (e) {
    note({ dnsfail: String((e && (e as Error).message) || e).slice(0, 120) });
  }
  if (!ip) {
    try {
      const r = await fetch('https://cloudflare-dns.com/dns-query?name=' + HOST + '&type=A', { headers: { Accept: 'application/dns-json' } });
      const j = await r.json();
      // deno-lint-ignore no-explicit-any
      ip = ((j && j.Answer) || []).map((x: any) => String(x.data)).find((d: string) => /^\d+\.\d+\.\d+\.\d+$/.test(d)) || null;
    } catch (e) {
      note({ dohfail: String((e && (e as Error).message) || e).slice(0, 120) });
    }
  }
  if (ip) ip4Cache = { ip, at: Date.now() };
  return ip;
}

async function openTls(ip4: string | null): Promise<Deno.TlsConn> {
  if (!ip4) return await Deno.connectTls({ hostname: HOST, port: 443 });
  const tcp = await Deno.connect({ hostname: ip4, port: 443 });
  try {
    return await Deno.startTls(tcp, { hostname: HOST });
  } catch (e) {
    try { tcp.close(); } catch { /* al dicht */ }
    throw e;
  }
}

async function h1(method: 'GET' | 'POST', path: string, headers: Record<string, string>, ip4: string | null = null): Promise<GRes> {
  const conn = await openTls(ip4);
  const fam = String((conn.remoteAddr as Deno.NetAddr).hostname || '').includes(':') ? 'v6' : 'v4';
  const timer = setTimeout(() => { try { conn.close(); } catch { /* al dicht */ } }, 20000);
  try {
    const lines = [`${method} ${path} HTTP/1.1`, `Host: ${HOST}`];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    if (method === 'POST') lines.push('Content-Length: 0');
    lines.push('Connection: close', '', '');
    const req = enc.encode(lines.join('\r\n'));
    let w = 0;
    while (w < req.length) w += await conn.write(req.subarray(w));
    const chunks: Uint8Array[] = [];
    let total = 0;
    const buf = new Uint8Array(32 * 1024);
    while (total < 8 * 1024 * 1024) {
      const n = await conn.read(buf);
      if (n === null) break;
      chunks.push(buf.slice(0, n));
      total += n;
    }
    const all = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    const he = indexOfSeq(all, [13, 10, 13, 10]);
    if (he < 0) throw new Error('geen HTTP-antwoord');
    const head = new TextDecoder().decode(all.slice(0, he));
    const status = Number((head.split('\r\n')[0].match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/) || [])[1] || 0);
    const hdr = (name: string) => {
      const m = head.match(new RegExp('^' + name + ':\\s*(.*)$', 'im'));
      return m ? m[1].trim() : null;
    };
    let body = all.slice(he + 4);
    if (/chunked/i.test(hdr('transfer-encoding') || '')) body = dechunk(body);
    if (/gzip/i.test(hdr('content-encoding') || '')) {
      body = new Uint8Array(await new Response(new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    }
    return { status, text: new TextDecoder().decode(body), type: hdr('content-type'), via: 'h1-' + fam };
  } finally {
    clearTimeout(timer);
    try { conn.close(); } catch { /* al dicht */ }
  }
}

async function viaFetch(method: 'GET' | 'POST', path: string, headers: Record<string, string>): Promise<GRes> {
  const r = await fetch('https://' + HOST + path, { method, headers });
  return { status: r.status, text: await r.text(), type: r.headers.get('content-type'), via: 'fetch' };
}

// Volgorde: HTTP/1.1 via IPv4, dan HTTP/1.1 zoals de server zelf kiest, dan fetch(). Het eerste antwoord
// zonder serverfout (status < 500) wint; anders het laatste antwoord.
async function garmin(method: 'GET' | 'POST', path: string, headers: Record<string, string>): Promise<GRes> {
  const ip = await ipv4();
  const tries: Array<[string, () => Promise<GRes>]> = [];
  if (ip) tries.push(['h1-ip4', () => h1(method, path, headers, ip)]);
  tries.push(['h1', () => h1(method, path, headers)]);
  tries.push(['fetch', () => viaFetch(method, path, headers)]);
  let last: GRes | null = null;
  let lastErr: unknown = null;
  for (const [name, run] of tries) {
    try {
      const r = await run();
      if (r.status && r.status < 500) return r;
      note({ attempt: name, via: r.via, garmin: r.status });
      last = r;
    } catch (e) {
      lastErr = e;
      note({ attempt: name, fail: String((e && (e as Error).message) || e).slice(0, 160) });
    }
  }
  if (last) return last;
  throw lastErr || new Error('geen verbinding');
}

// Diagnose (alleen voor ingelogde gebruikers): via welk soort adres ziet Garmin's Cloudflare deze server?
// Geeft alleen v4/v6 + Cloudflare-locatie terug, geen adressen.
async function diag(): Promise<Record<string, string>> {
  const pick = (t: string) => {
    const ip = (t.match(/^ip=(.*)$/m) || [])[1] || '';
    const colo = (t.match(/^colo=(.*)$/m) || [])[1] || '?';
    return (ip.includes(':') ? 'v6' : ip ? 'v4' : '?') + ' ' + colo;
  };
  const out: Record<string, string> = {};
  const ip = await ipv4();
  out.dnsA = ip ? 'ok' : 'geen';
  for (const [name, run] of [
    ['fetch', () => viaFetch('GET', '/cdn-cgi/trace', {})],
    ['h1', () => h1('GET', '/cdn-cgi/trace', {})],
    ['h1-ip4', () => h1('GET', '/cdn-cgi/trace', {}, ip)],
  ] as Array<[string, () => Promise<GRes>]>) {
    try {
      const r = await run();
      out[name] = r.status + ' ' + pick(r.text);
    } catch (e) {
      out[name] = 'fout ' + String((e && (e as Error).message) || e).slice(0, 80);
    }
  }
  return out;
}

function cors(origin: string | null): Record<string, string> {
  const h: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin && ORIGINS.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

function out(status: number, body: unknown, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(origin), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// Verloopmoment (exp, in seconden) uit het token van Garmin; 0 als het niet te lezen is
function jwtExp(token: string): number {
  try {
    const p = token.split('.')[1];
    const b64 = p.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((p.length + 3) % 4);
    return Number(JSON.parse(atob(b64)).exp) || 0;
  } catch {
    return 0;
  }
}

// Is dit een ingelogde Gymbie-gebruiker?
async function userOk(req: Request): Promise<boolean> {
  const auth = req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/i.test(auth)) return false;
  const apikey = req.headers.get('apikey') || Deno.env.get('SUPABASE_ANON_KEY') || '';
  const r = await fetch(Deno.env.get('SUPABASE_URL') + '/auth/v1/user', { headers: { Authorization: auth, apikey } });
  await r.body?.cancel();
  return r.ok;
}

// Alleen de velden die Gymbie gebruikt (geen naam, foto's of andere gegevens van het Garmin-profiel)
// deno-lint-ignore no-explicit-any
function slimActivity(a: any) {
  return {
    activityId: a.activityId,
    activityName: a.activityName,
    startTimeGMT: a.startTimeGMT,
    beginTimestamp: a.beginTimestamp,
    duration: a.duration,
    elapsedDuration: a.elapsedDuration,
    distance: a.distance,
    averageHR: a.averageHR,
    maxHR: a.maxHR,
    calories: a.calories,
    manualActivity: a.manualActivity,
    activityType: { typeKey: a.activityType && a.activityType.typeKey },
  };
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== 'POST') return out(405, { error: 'method' }, origin);
  if (!(await userOk(req))) return out(401, { error: 'auth' }, origin);

  // deno-lint-ignore no-explicit-any
  let b: any;
  try {
    b = await req.json();
  } catch {
    return out(400, { error: 'body' }, origin);
  }

  try {
    if (b && b.op === 'token') {
      const key = typeof b.key === 'string' ? b.key.trim() : '';
      if (!key || key.length > 2000 || /\s/.test(key)) return out(422, { error: 'key' }, origin);
      // Vorm van de sleutel (alleen lengtes per stuk, nooit de sleutel zelf): komt hij heel aan?
      const shape = key.split('.').map((s) => s.length).join('.') + (key.startsWith('GCDC_') ? ' GCDC' : ' ?');
      const r = await garmin('POST', TOKEN_PATH, { Accept: '*/*', Authorization: 'ApiKey ' + key, 'User-Agent': UA });
      const txt = r.text.trim();
      note({ op: 'token', via: r.via, shape, garmin: r.status, type: r.type, len: txt.length, jwt: txt.split('.').length === 3 }, r.status < 300 ? undefined : txt);
      if ([400, 401, 403, 404].includes(r.status)) return out(422, { error: 'key', status: r.status }, origin);
      if (r.status === 429) return out(429, { error: 'busy' }, origin);
      if (r.status < 200 || r.status >= 300 || !txt) return out(502, { error: 'garmin', status: r.status }, origin);
      // Soms als JSON? Dan het token eruit halen
      let tok = txt;
      if (tok.startsWith('{')) {
        try {
          const j = JSON.parse(tok);
          tok = String(j.access_token || j.accessToken || j.token || '');
        } catch { /* gewoon tekst */ }
      }
      if (!tok) return out(502, { error: 'garmin', status: r.status }, origin);
      return out(200, { token: tok, exp: jwtExp(tok) }, origin);
    }

    if (b && b.op === 'get') {
      const token = typeof b.token === 'string' ? b.token : '';
      const path = typeof b.path === 'string' ? b.path : '';
      if (!token || token.length > 8000 || !PATHS.some((p) => p.test(path))) return out(400, { error: 'path' }, origin);
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(b.query || {})) {
        if (QUERY_KEYS.has(k) && /^[\w-]{1,20}$/.test(String(v))) q.set(k, String(v));
      }
      const qs = q.toString();
      const r = await garmin('GET', path + (qs ? '?' + qs : ''), { Accept: 'application/json', Authorization: 'Bearer ' + token, 'User-Agent': UA });
      const txt = r.text;
      const ok = r.status >= 200 && r.status < 300;
      note({ op: 'get', via: r.via, path: path.replace(/\d{4}-\d{2}-\d{2}/g, 'D'), garmin: r.status, len: txt.length }, ok ? undefined : txt);
      if (r.status === 401 || r.status === 403) return out(409, { error: 'token', status: r.status }, origin);
      if (r.status === 429) return out(429, { error: 'busy' }, origin);
      if (!ok) return out(502, { error: 'garmin', status: r.status }, origin);
      let data = txt ? JSON.parse(txt) : null;
      if (path === ACTIVITIES && Array.isArray(data)) data = data.map(slimActivity);
      return out(200, { data }, origin);
    }

    if (b && b.op === 'diag') {
      const d = await diag();
      note({ op: 'diag', ...d });
      return out(200, d, origin);
    }

    return out(400, { error: 'op' }, origin);
  } catch (e) {
    note({ op: b && b.op, crash: String((e && (e as Error).message) || e).slice(0, 200) });
    return out(502, { error: 'garmin' }, origin);
  }
});
