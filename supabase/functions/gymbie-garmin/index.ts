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
      const r = await fetch(GARMIN + TOKEN_PATH, { method: 'POST', headers: { Accept: '*/*', Authorization: 'ApiKey ' + key } });
      const txt = (await r.text()).trim();
      if ([400, 401, 403, 404].includes(r.status)) return out(422, { error: 'key', status: r.status }, origin);
      if (r.status === 429) return out(429, { error: 'busy' }, origin);
      if (!r.ok || !txt) return out(502, { error: 'garmin', status: r.status }, origin);
      return out(200, { token: txt, exp: jwtExp(txt) }, origin);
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
      const r = await fetch(GARMIN + path + (qs ? '?' + qs : ''), {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
      });
      if (r.status === 401 || r.status === 403) { await r.body?.cancel(); return out(409, { error: 'token', status: r.status }, origin); }
      if (r.status === 429) { await r.body?.cancel(); return out(429, { error: 'busy' }, origin); }
      if (!r.ok) { await r.body?.cancel(); return out(502, { error: 'garmin', status: r.status }, origin); }
      const txt = await r.text();
      let data = txt ? JSON.parse(txt) : null;
      if (path === ACTIVITIES && Array.isArray(data)) data = data.map(slimActivity);
      return out(200, { data }, origin);
    }

    return out(400, { error: 'op' }, origin);
  } catch {
    return out(502, { error: 'garmin' }, origin);
  }
});
