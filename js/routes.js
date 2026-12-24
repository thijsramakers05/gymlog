// Routes van buitentrainingen uit Garmin (1.33.0, supabase/routes.sql).
// - De iPhone-opdracht levert het originele trainingsbestand af (zip met .fit). Hier lezen we er alleen de lijn uit;
//   daarna wordt het bestand op de server gewist.
// - Een training bewaart `route` (de hele lijn) en `routeCut` (zonder begin en eind), als compacte tekst (encoded polyline).
//   Wat vrienden te zien krijgen bepaalt de database (strip_hidden): niets, routeCut of route.
// - Bewaarde routes staan bij de routes van Duur: S.endu.routes = [{ id, name, km, sport, line }]. Zonder `line` is het een
//   route die met de hand is ingevoerd.
import { S, putSession } from './store.js';
import * as cloud from './cloud.js';
import * as G from './garmin.js';
import { VERSION } from './changelog.js';
import { isCardio, sportOf, cardioDur } from './plan.js';
import { uid } from './util.js';
import { enduSet } from './endu.js';

// ---------- Rekenen op de kaart (punten zijn [breedte, lengte]) ----------
const R = 6371008.8;
const RAD = Math.PI / 180;
export function dist(a, b) {
  const x = (b[1] - a[1]) * RAD * Math.cos(((a[0] + b[0]) / 2) * RAD);
  return Math.hypot(x, (b[0] - a[0]) * RAD) * R;
}
export const lineLen = (q) => q.reduce((s, p, i) => (i ? s + dist(q[i - 1], p) : 0), 0);

// Lijn uitdunnen (Douglas-Peucker): punten die minder dan `tol` meter van de lijn liggen mogen weg
export function thin(q, tol) {
  if (q.length < 3) return q;
  const k = Math.cos(q[0][0] * RAD);
  const xy = q.map((p) => [p[1] * RAD * R * k, p[0] * RAD * R]);
  const keep = new Uint8Array(q.length);
  keep[0] = 1;
  keep[q.length - 1] = 1;
  const todo = [[0, q.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [x1, y1] = xy[a];
    const dx = xy[b][0] - x1;
    const dy = xy[b][1] - y1;
    const len2 = dx * dx + dy * dy;
    let max = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const f = len2 ? Math.max(0, Math.min(1, ((xy[i][0] - x1) * dx + (xy[i][1] - y1) * dy) / len2)) : 0;
      const d = Math.hypot(xy[i][0] - x1 - f * dx, xy[i][1] - y1 - f * dy);
      if (d > max) { max = d; at = i; }
    }
    if (max > tol) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return q.filter((_, i) => keep[i]);
}

// Encoded polyline, 5 cijfers achter de komma (ongeveer 1 meter)
export function encode(q) {
  let la = 0;
  let lo = 0;
  let s = '';
  const put = (n) => {
    let v = n < 0 ? ~(n << 1) : n << 1;
    while (v >= 32) { s += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; }
    s += String.fromCharCode(v + 63);
  };
  for (const p of q) {
    const x = Math.round(p[0] * 1e5);
    const y = Math.round(p[1] * 1e5);
    put(x - la);
    put(y - lo);
    la = x;
    lo = y;
  }
  return s;
}
export function decode(s) {
  const out = [];
  let i = 0;
  let la = 0;
  let lo = 0;
  const get = () => {
    let r = 0;
    let sh = 0;
    let b;
    do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32 && i < s.length);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < s.length) { la += get(); lo += get(); out.push([la / 1e5, lo / 1e5]); }
  return out.filter((p) => Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180);
}

// ---------- Bestand lezen ----------
// Zip met één .fit erin. Garmin zet de maten pas achteraan, dus via de inhoudsopgave.
export async function unzip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let e = u8.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('zip: geen einde');
  let p = dv.getUint32(e + 16, true);
  const n = dv.getUint16(e + 10, true);
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true);
    const off = dv.getUint32(p + 42, true);
    if (/\.fit$/i.test(new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)))) {
      const at = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
      const raw = u8.slice(at, at + size);
      if (method === 0) return raw;
      return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    }
    p += 46 + nl + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  throw new Error('zip: geen .fit');
}

// .fit: de meetpunten (bericht 20) en van de training (bericht 18) de begintijd en het soort
const FIT_T0 = 631065600; // .fit telt seconden vanaf 31-12-1989
export function readFit(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (String.fromCharCode(...u8.subarray(8, 12)) !== '.FIT') throw new Error('fit: verkeerd begin');
  let p = u8[0];
  const end = p + dv.getUint32(4, true);
  const defs = {};
  const pts = [];
  let start = 0;
  let sub = null;
  while (p < end) {
    const h = u8[p++];
    if (!(h & 0x80) && (h & 0x40)) {
      const le = u8[p + 1] === 0;
      const g = dv.getUint16(p + 2, le);
      const nf = u8[p + 4];
      p += 5;
      const f = [];
      let size = 0;
      for (let i = 0; i < nf; i++, p += 3) { f.push([u8[p], size, u8[p + 1]]); size += u8[p + 1]; }
      if (h & 0x20) { const nd = u8[p++]; for (let i = 0; i < nd; i++, p += 3) size += u8[p + 1]; }
      defs[h & 15] = { le, g, f, size };
      continue;
    }
    const d = defs[h & 0x80 ? (h >> 5) & 3 : h & 15];
    if (!d) throw new Error('fit: onbekend bericht');
    if (d.g === 20) {
      let la;
      let lo;
      for (const [num, o, s] of d.f) {
        if (num === 0 && s === 4) la = dv.getInt32(p + o, d.le);
        else if (num === 1 && s === 4) lo = dv.getInt32(p + o, d.le);
      }
      if (la !== undefined && lo !== undefined && la !== 0x7fffffff && lo !== 0x7fffffff && (la || lo)) {
        pts.push([(la * 180) / 2 ** 31, (lo * 180) / 2 ** 31]);
      }
    } else if (d.g === 18 && sub === null) {
      sub = 0;
      for (const [num, o, s] of d.f) {
        if (num === 2 && s === 4) { const v = dv.getUint32(p + o, d.le); if (v !== 0xffffffff) start = (v + FIT_T0) * 1000; } else if (num === 6 && s === 1) sub = u8[p + o];
      }
    }
    p += d.size;
  }
  if (p !== end) throw new Error('fit: niet heel');
  return { pts, start, virtual: sub === 58 }; // 58 = virtuele training (Zwift): die plekken bestaan niet echt
}

const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
export async function readFile(b64) {
  const u8 = bytesOf(b64);
  return readFit(u8[0] === 0x50 && u8[1] === 0x4b ? await unzip(u8) : u8);
}

// ---------- Begin en eind weglaten ----------
// Alles binnen een cirkel rond je begin- en eindpunt valt weg. Het midden van die cirkel ligt niet op je beginpunt maar
// een stukje ernaast, steeds op dezelfde geheime plek (S.endu.rouOff, gaat nooit naar vrienden). Anders zou iemand met
// een paar routes het midden, en dus je huis, kunnen uitrekenen. Er valt zo minstens 210 meter weg, hemelsbreed.
const CUT_R = 350;
const OFF_MIN = 70;
const OFF_MAX = 140;
async function cutOffset() {
  const o = S.endu && S.endu.rouOff;
  if (o && isFinite(o.a) && o.d >= OFF_MIN && o.d <= OFF_MAX) return o;
  const r = crypto.getRandomValues(new Uint32Array(2));
  const n = { a: (r[0] / 2 ** 32) * 2 * Math.PI, d: OFF_MIN + (r[1] / 2 ** 32) * (OFF_MAX - OFF_MIN) };
  await enduSet({ rouOff: n });
  return n;
}
const shift = (p, o) => [p[0] + (Math.cos(o.a) * o.d) / R / RAD, p[1] + (Math.sin(o.a) * o.d) / R / RAD / Math.cos(p[0] * RAD)];
// Eerste plek op de lijn buiten de cirkel: { i: lijnstuk, f: hoever op dat stuk, p: punt }
function firstOut(q, c) {
  for (let i = 0; i < q.length - 1; i++) {
    const n = Math.max(1, Math.ceil(dist(q[i], q[i + 1]) / 5));
    for (let j = 0; j <= n; j++) {
      const f = j / n;
      const p = [q[i][0] + (q[i + 1][0] - q[i][0]) * f, q[i][1] + (q[i + 1][1] - q[i][1]) * f];
      if (dist(p, c) >= CUT_R) return { i, f, p };
    }
  }
  return null;
}
export function cutLine(q, off) {
  if (q.length < 2) return null;
  const n = q.length;
  const a = firstOut(q, shift(q[0], off));
  const z = firstOut([...q].reverse(), shift(q[n - 1], off));
  if (!a || !z) return null;
  const zi = n - 2 - z.i; // hetzelfde lijnstuk, van voren geteld
  if (a.i > zi || (a.i === zi && a.f >= 1 - z.f)) return null;
  const out = [a.p, ...q.slice(a.i + 1, zi + 1), z.p];
  return lineLen(out) >= 400 ? out : null;
}

// Van meetpunten naar wat we bij de training bewaren
async function build(pts) {
  let tol = lineLen(pts) > 40000 ? 10 : 5;
  let q = thin(pts, tol);
  while (q.length > 1500) { tol *= 2; q = thin(pts, tol); }
  const cut = cutLine(q, await cutOffset());
  return { route: encode(q), routeCut: cut ? encode(cut) : null };
}
const withRoute = (s, r) => {
  const n = { ...s, route: r.route };
  if (r.routeCut) n.routeCut = r.routeCut; else delete n.routeCut;
  return n;
};
export const hasRoute = (s) => !!s && isCardio(s) && typeof s.route === 'string' && s.route.length > 5;

// Route weg bij een training. `route` blijft leeg staan, zodat hij niet opnieuw wordt opgehaald.
export function clearRoute(s) {
  const n = { ...s, route: '' };
  delete n.routeCut;
  return putSession(n);
}

// ---------- Ophalen ----------
const AUTO_MS = 5 * 60 * 1000;
const WAIT_MS = 12 * 3600e3; // zo lang wachten op een training die nog niet in Gymbie staat
export const routesOn = () => G.gState().rouOn !== false;
export const routesGot = () => Number(G.gState().rouGot) || 0; // laatst een routebestand ontvangen
const noFn = (e) => e && (e.code === 'PGRST202' || e.status === 404); // database nog zonder routes.sql
// Bestanden die we niet konden lezen: laten staan, een volgende versie probeert het opnieuw
const badList = () => { const b = G.gState().rouBad; return b && b.v === VERSION ? b.ids : []; };

function findSession(id, start) {
  const s = S.sessions.find((x) => isCardio(x) && String(x.garminId || '') === id);
  if (s || !start) return s || null;
  // Zelf ingevoerd in plaats van uit Garmin gekomen: zelfde begintijd (een half uur speling)
  const own = S.sessions.filter((x) => isCardio(x) && !x.garminId && !x.imported && Math.abs(x.start - start) <= 30 * 60000);
  return own.length === 1 ? own[0] : null;
}
const done = (id) => cloud.rpc('garmin_route_done', { p_id: id });

async function take(row, st) {
  const id = String(row.garmin_id);
  let f;
  try {
    f = await readFile(row.file);
  } catch (e) {
    console.error('route', e);
    G.gSet({ rouBad: { v: VERSION, ids: [...badList(), id].slice(-50) } });
    return null;
  }
  let s = findSession(id, f.start);
  if (!s && !st.synced) { // misschien heeft een ander toestel hem al toegevoegd
    st.synced = true;
    await cloud.syncNow();
    s = findSession(id, f.start);
  }
  const usable = !f.virtual && f.pts.length > 1 && lineLen(f.pts) >= 200;
  if (s && usable && !hasRoute(s)) {
    s = withRoute(s, await build(f.pts));
    await putSession(s);
    await done(id);
    return s;
  }
  const ignored = ((S.endu && S.endu.gIgnore) || []).map(String).includes(id);
  // Geen training gevonden: pas opgeven als het postvak net gelezen is, anders kan de training daar nog in zitten
  if (s || !usable || ignored || (st.inboxRead && Date.now() - f.start > WAIT_MS)) await done(id);
  return null;
}

// Uitpakken kan vanaf iOS 16.4. Op een ouder toestel blijven de bestanden gewoon wachten.
const canUnzip = () => { try { return !!new DecompressionStream('deflate-raw'); } catch (e) { return false; } };
let busy = null;
// Leest de routebestanden die klaarstaan. Geeft de trainingen terug die een route kregen.
export function syncRoutes({ manual = false } = {}) {
  if (!G.connected() || !cloud.loggedIn() || !canUnzip()) return Promise.resolve([]);
  if (busy) return busy;
  if (!manual && Date.now() - (G.gState().rouAt || 0) < AUTO_MS) return Promise.resolve([]);
  busy = (async () => {
    G.gSet({ rouAt: Date.now() });
    const out = [];
    const seen = new Set(badList());
    const st = { synced: false, inboxRead: Date.now() - (G.gState().last || 0) < 60000 };
    try {
      for (let round = 0; round < 20; round++) { // de server geeft er steeds hoogstens 2
        const rows = await cloud.rpc('garmin_route_files');
        const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.garmin_id && r.file);
        const fresh = list.filter((r) => !seen.has(String(r.garmin_id)));
        if (!fresh.length) {
          // Beide plekken bezet door bestanden waar we niets mee kunnen: opgeven, anders komt de rest er nooit door
          if (list.length < 2 || !st.inboxRead) break;
          for (const r of list) await done(String(r.garmin_id));
          continue;
        }
        G.gSet({ rouGot: Date.now() });
        for (const r of fresh) {
          seen.add(String(r.garmin_id));
          const s = await take(r, st);
          if (s) out.push(s);
        }
      }
    } catch (e) {
      if (!noFn(e) && !out.length) throw e;
    }
    return out;
  })().finally(() => { busy = null; });
  return busy;
}

// Staat het ophalen aan, en kwam er al eens een route binnen? Geeft true als er iets veranderde.
export async function refreshRoutes() {
  if (!G.connected() || !cloud.loggedIn()) return false;
  const before = JSON.stringify([routesOn(), !!routesGot()]);
  const rows = await cloud.rpc('garmin_routes_status');
  const r = Array.isArray(rows) ? rows[0] : null;
  if (r) G.gSet({ rouOn: r.is_on !== false, rouGot: Math.max(routesGot(), r.last_got ? Date.parse(r.last_got) || 0 : 0) });
  return JSON.stringify([routesOn(), !!routesGot()]) !== before;
}
export async function setRoutesOn(on) {
  const before = routesOn();
  G.gSet({ rouOn: !!on });
  try { await cloud.rpc('garmin_routes_set', { p_on: !!on }); } catch (e) { G.gSet({ rouOn: before }); throw e; }
}

// ---------- Zelfde rondje herkennen ----------
const infos = new Map(); // lijn → { q, len, cmp, c (midden) }
export function lineInfo(line) {
  let x = infos.get(line);
  if (!x) {
    const q = decode(line);
    const la = q.map((p) => p[0]);
    const lo = q.map((p) => p[1]);
    // cmp = lengte om mee te vergelijken: grover uitgedund, want een onrustige gps maakt de lijn langer dan de route is
    x = { q, len: lineLen(q), cmp: lineLen(thin(q, 15)), c: [(Math.min(...la) + Math.max(...la)) / 2, (Math.min(...lo) + Math.max(...lo)) / 2] };
    if (infos.size > 500) infos.clear();
    infos.set(line, x);
  }
  return x;
}
// Deel van lijn A (100 plekken, gelijk verdeeld) dat binnen 40 meter van lijn B ligt
function cover(A, B, k) {
  const xy = (p) => [(p[1] - A.c[1]) * RAD * R * k, (p[0] - A.c[0]) * RAD * R];
  const a = A.q.map(xy);
  const b = B.q.map(xy);
  const step = A.len / 100;
  let hit = 0;
  let n = 0;
  let next = 0;
  let walked = 0;
  const near = (x, y) => {
    for (let j = 1; j < b.length; j++) {
      const [x1, y1] = b[j - 1];
      const dx = b[j][0] - x1;
      const dy = b[j][1] - y1;
      const l2 = dx * dx + dy * dy;
      const f = l2 ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / l2)) : 0;
      if (Math.hypot(x - x1 - f * dx, y - y1 - f * dy) <= 40) return true;
    }
    return false;
  };
  for (let i = 1; i < a.length; i++) {
    const l = Math.hypot(a[i][0] - a[i - 1][0], a[i][1] - a[i - 1][1]);
    while (l && next <= walked + l) {
      const f = (next - walked) / l;
      n++;
      if (near(a[i - 1][0] + (a[i][0] - a[i - 1][0]) * f, a[i - 1][1] + (a[i][1] - a[i - 1][1]) * f)) hit++;
      next += step;
    }
    walked += l;
  }
  return n ? hit / n : 0;
}
const pairs = new Map();
export function sameRoute(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const key = a < b ? a + '|' + b : b + '|' + a;
  if (pairs.has(key)) return pairs.get(key);
  const A = lineInfo(a);
  const B = lineInfo(b);
  const L = Math.max(A.cmp, B.cmp);
  const ok = A.q.length > 1 && B.q.length > 1
    && Math.abs(A.cmp - B.cmp) <= Math.max(200, L * 0.07)
    && dist(A.c, B.c) <= 250 + L * 0.02
    && (() => { const k = Math.cos(A.c[0] * RAD); return cover(A, B, k) >= 0.9 && cover(B, A, k) >= 0.9; })();
  if (pairs.size > 4000) pairs.clear();
  pairs.set(key, ok);
  return ok;
}

// ---------- Bewaarde routes ----------
export const savedRoutes = () => ((S.endu && S.endu.routes) || []);
export const routeById = (id) => savedRoutes().find((r) => r.id === id) || null;
const sportFits = (r, sp) => r.sport === sp || r.sport === 'both';
// Trainingen op deze lijn, nieuwste eerst
export const timesOn = (line, fits) => S.sessions.filter((s) => hasRoute(s) && fits(sportOf(s)) && sameRoute(s.route, line)).sort((a, b) => b.start - a.start);
export const routeTimes = (r) => (r && r.line ? timesOn(r.line, (sp) => sportFits(r, sp)) : []);
export const savedFor = (s) => (hasRoute(s) ? savedRoutes().find((r) => r.line && sportFits(r, sportOf(s)) && sameRoute(r.line, s.route)) || null : null);
// Seconden per kilometer (lager = sneller), of null als tijd of afstand ontbreekt
export const paceOf = (s) => (s.dist > 0 && cardioDur(s) > 0 ? cardioDur(s) / s.dist : null);
// Snelste per sport: een rit en een run op hetzelfde rondje vergelijken we niet
export function bestIds(list) {
  const best = {};
  list.forEach((s) => { const p = paceOf(s); const sp = sportOf(s); if (p && (!best[sp] || p < best[sp].p)) best[sp] = { p, id: s.id }; });
  return new Set(Object.entries(best).filter(([sp]) => list.filter((s) => sportOf(s) === sp && paceOf(s)).length > 1).map(([, b]) => b.id));
}
export const canSave = (s) => hasRoute(s) && sportOf(s) !== 'swim';
export async function saveRoute(s, name, id) {
  const line = { line: s.route, km: Math.round((s.dist || lineInfo(s.route).len) / 10) / 100 };
  const old = id && routeById(id);
  const r = old ? { ...old, ...line } : { id: uid(), name: name.trim().slice(0, 60), sport: sportOf(s), ...line };
  await enduSet({ routes: old ? savedRoutes().map((x) => (x.id === id ? r : x)) : [...savedRoutes(), r] });
  return r;
}
export const renameRoute = (id, name) => enduSet({ routes: savedRoutes().map((r) => (r.id === id ? { ...r, name: name.trim().slice(0, 60) } : r)) });
export const deleteRoute = (id) => enduSet({ routes: savedRoutes().filter((r) => r.id !== id) });

// Rondjes die je vaker deed maar nog geen naam hebben, vaakst eerst
export function repeats(max = 5) {
  const groups = [];
  for (const s of S.sessions) {
    if (!canSave(s) || savedFor(s)) continue;
    const g = groups.find((x) => sportOf(x[0]) === sportOf(s) && sameRoute(x[0].route, s.route));
    if (g) g.push(s); else groups.push([s]);
  }
  return groups.filter((g) => g.length > 1).sort((a, b) => b.length - a.length).slice(0, max);
}

// ---------- Tekenen ----------
const SCALES = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
// line = de lijn; cut = het deel dat vrienden zien (de rest wordt dan lichter); dots = begin en eind aangeven
export function routeSvg(line, { cut = null, dots = true, w = 340, thumb = false, label = '' } = {}) {
  const { q } = lineInfo(line);
  if (q.length < 2) return '';
  const pad = thumb ? 5 : 20;
  const k = Math.cos(q[0][0] * RAD);
  const X = q.map((p) => p[1] * k);
  const Y = q.map((p) => -p[0]);
  const x0 = Math.min(...X);
  const y0 = Math.min(...Y);
  const sx = Math.max(...X) - x0 || 1e-9;
  const sy = Math.max(...Y) - y0 || 1e-9;
  const h = thumb ? w : Math.round(Math.max(170, Math.min(300, ((w - 2 * pad) * sy) / sx + 2 * pad)));
  const z = Math.min((w - 2 * pad) / sx, (h - 2 * pad) / sy);
  const ox = (w - sx * z) / 2;
  const oy = (h - sy * z) / 2;
  const at = (p) => [(p[1] * k - x0) * z + ox, (-p[0] - y0) * z + oy];
  const path = (pts) => 'M' + pts.map((p) => at(p).map((v) => v.toFixed(1)).join(' ')).join('L');
  const dot = (p, cls) => { const [x, y] = at(p); return `<circle class="${cls}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5"/>`; };
  let bar = '';
  if (!thumb) {
    const perM = z / RAD / R; // beeldpunten per meter
    const m = [...SCALES].reverse().find((v) => v * perM <= w * 0.28);
    if (m) bar = `<path class="rou-bar" d="M12 ${h - 14}v5h${(m * perM).toFixed(1)}v-5"/><text class="rou-bar-t" x="${(18 + m * perM).toFixed(1)}" y="${h - 8}">${m >= 1000 ? m / 1000 + ' km' : m + ' m'}</text>`;
  }
  return `<svg class="${thumb ? 'rou-thumb' : 'rou-svg'}" viewBox="0 0 ${w} ${h}" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>
    <path class="rou-line${cut ? ' dim' : ''}" d="${path(q)}"/>${cut ? `<path class="rou-line" d="${path(lineInfo(cut).q)}"/>` : ''}${bar}
    ${dots && !thumb ? dot(q[q.length - 1], 'rou-end') + dot(q[0], 'rou-start') : ''}</svg>`;
}
