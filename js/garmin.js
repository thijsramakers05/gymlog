// Garmin-koppeling (1.21.0) via een iPhone-opdracht.
// - Garmin weigert verzoeken vanaf servers in een datacentrum (ook via ons doorgeefluik uit 1.20.0). Daarom haalt
//   een iPhone-opdracht ("Gymbie Garmin" in de Opdrachten-app) de gegevens op vanaf de telefoon zelf en levert ze
//   af in een privé postvak in Supabase (tabel garmin_inbox, zie supabase/garmin.sql), met een ophaalcode.
// - De Garmin-sleutel staat alleen in die opdracht op de telefoon; Gymbie ziet hem nooit.
// - Gymbie leest het postvak bij openen en terugkomen: runs, ritten en zwemtrainingen worden gewone cardiosessies
//   (src:'garmin', garminId) en worden afgevinkt in het duurschema als ze bij een open training passen.
// - Verwijderde Garmin-trainingen komen niet terug: hun id staat in S.endu.gIgnore (synct mee).
// - Aan/uit staat in S.endu.gOn (synct mee, dus ook op een ander toestel). Keuzes per toestel in localStorage.
// - Herstel-check: HRV van afgelopen nacht + rusthartslag t.o.v. de 7 dagen ervoor.
// - Krachttraining (1.24.0): hoort hij bij een workout die je in Gymbie logde (zelfde tijd, of de enige van die dag),
//   dan krijgt die workout de hartslag en kcal erbij. Anders wordt het een workout zonder oefeningen (src:'garmin').
//   Log je de workout later alsnog in Gymbie, dan gaat die Garmin-workout erin op.
import { S, putSession, deleteSession } from './store.js';
import * as cloud from './cloud.js';
import { uid, addDays, startOfDay, DAY } from './util.js';
import { dayKey, isCardio, planFor } from './plan.js';
import { t } from './i18n.js';
import * as E from './endu.js';

const LS = 'gymbie-garmin';
const AUTO_MS = 5 * 60 * 1000; // vanzelf in het postvak kijken hoogstens eens per 5 minuten
const STATUS_MS = 6 * 3600e3; // laatste aflevering opvragen als het postvak leeg is: hoogstens eens per 6 uur
export const STALE_DAYS = 3; // zo lang niets ontvangen → melding

// ---------- Opslag op dit toestel ----------
export function gState() {
  try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; }
}
function gSave(o) {
  try { localStorage.setItem(LS, JSON.stringify(o)); } catch (e) { /* privémodus */ }
}
export const gSet = (patch) => gSave({ ...gState(), ...patch });
// Opruimen uit 1.20.0: sleutel en token stonden op het toestel; die zijn niet meer nodig
(() => {
  const s = gState();
  if (!('key' in s) && !('token' in s)) return;
  ['key', 'token', 'exp', 'keyExp', 'keyBad', 'since', 'last'].forEach((k) => { delete s[k]; });
  gSave(s);
})();
export const connected = () => !!(S.endu && S.endu.gOn);
export const recoveryOn = () => connected() && gState().recovery !== false;
export const importAll = () => gState().all !== false;

// Laatste keer dat de opdracht iets afleverde (ms), of 0
export const lastDrop = () => Number(gState().lastDrop) || 0;
// Lang niets ontvangen? ('never' = code gemaakt maar nog nooit iets binnen, 'stale' = te lang geleden)
export function dropProblem() {
  if (!connected()) return null;
  const s = gState();
  const last = lastDrop();
  if (last) return Date.now() - last > STALE_DAYS * DAY ? 'stale' : null;
  const since = Number(s.codeAt) || 0;
  return since && Date.now() - since > DAY ? 'never' : null;
}

// Foutcode → tekst voor de gebruiker
export function errText(e) {
  const c = e && e.code;
  if (c === 'offline') return t('errOffline');
  if (c === 'no_session' || c === 'login') return t('gErrLogin');
  return t('gErrFetch');
}

// ---------- Ophaalcode ----------
// Maakt een nieuwe code (de oude werkt daarna niet meer). Geeft de code één keer terug.
export async function newCode() {
  if (!cloud.loggedIn()) { const e = new Error('login'); e.code = 'login'; throw e; }
  const code = await cloud.rpc('garmin_code_new');
  gSet({ codeAt: Date.now(), lastDrop: 0, statusAt: Date.now() });
  if (!connected()) await E.enduSet({ gOn: true });
  return String(code || '');
}

// Status van de code op de server (laatste aflevering). Zet gOn uit als er geen code meer is.
export async function refreshStatus() {
  if (!cloud.loggedIn()) return null;
  const rows = await cloud.rpc('garmin_code_status');
  const r = Array.isArray(rows) ? rows[0] : null;
  if (!r) {
    gSet({ statusAt: Date.now() });
    if (connected()) await E.enduSet({ gOn: false });
    return null;
  }
  const ld = r.last_drop ? Date.parse(r.last_drop) : 0;
  gSet({ statusAt: Date.now(), codeAt: Date.parse(r.created_at) || gState().codeAt || 0, lastDrop: Math.max(ld, lastDrop()) });
  return r;
}

export async function disconnect() {
  if (cloud.loggedIn()) await cloud.rpc('garmin_code_revoke');
  await E.enduSet({ gOn: false });
  try { localStorage.removeItem(LS); localStorage.removeItem(LS + '-rec'); } catch (e) { /* niets */ }
  rec = null;
}

// ---------- Activiteiten ----------
export function gSport(a) {
  const k = String((a && a.activityType && a.activityType.typeKey) || '').toLowerCase();
  if (/swim/.test(k)) return 'swim';
  if (/run|treadmill/.test(k)) return 'run';
  if (/cycl|bik|ride|spin/.test(k)) return 'bike';
  return null;
}

function toSession(a, sp) {
  let start = Number(a.beginTimestamp) || 0;
  if (!start && a.startTimeGMT) start = Date.parse(String(a.startTimeGMT).replace(' ', 'T') + 'Z') || 0;
  const durS = Number(a.duration) || Number(a.elapsedDuration) || 0;
  const r = (v) => (Number(v) > 0 ? Math.round(Number(v)) : null);
  return {
    id: uid(),
    kind: 'cardio',
    sport: sp,
    name: String(a.activityName || t('enSport_' + sp)).slice(0, 60),
    gymId: null,
    templateId: null,
    start,
    end: start + Math.round(durS * 1000),
    items: [],
    dist: r(a.distance),
    hr: r(a.averageHR),
    hrMax: r(a.maxHR),
    kcal: r(a.calories),
    feel: null,
    note: '',
    goal: '',
    garminId: String(a.activityId),
    src: 'garmin',
  };
}

// ---------- Krachttraining (1.24.0) ----------
export const gStrength = (a) => /strength|fitness_equipment/.test(String((a && a.activityType && a.activityType.typeKey) || '').toLowerCase());
const isGym = (s) => !!s && !isCardio(s) && !s.imported;
// Workout die alleen uit Garmin komt (geen oefeningen)
export const garminOnly = (s) => isGym(s) && s.src === 'garmin' && !(s.items && s.items.length);
const near = (a, b, slack) => a.start <= (b.end || b.start) + slack && (a.end || a.start) >= b.start - slack;
const SLACK = 30 * 60000;
const hrOf = (a, b) => ({ hr: a.hr || b.hr || null, hrMax: a.hrMax || b.hrMax || null, kcal: a.kcal || b.kcal || null });
// Hartslag en kcal van een andere opname erbij; wat er al stond blijft staan
export const withHr = (own, g) => ({ ...own, ...hrOf(own, g) });
// Bij een Garmin-training gaan de waarden van Garmin voor, maar ontbreekt er een, dan blijft die van het horloge
const withGarmin = (own, g) => ({ ...own, ...hrOf(g, own), garminId: g.garminId });

function toGym(a) {
  const c = toSession(a, 'run'); // zelfde tijden en hartslag
  return {
    id: c.id, name: String(a.activityName || t('gStrengthName')).slice(0, 60), gymId: null, templateId: null,
    start: c.start, end: c.end, items: [], hr: c.hr, hrMax: c.hrMax, kcal: c.kcal, note: '', garminId: c.garminId, src: 'garmin',
  };
}
// Een in Gymbie gelogde workout die bij Garmin-training g hoort: zelfde tijd (±30 min), of de enige van die dag
function ownGymFor(g, list = S.sessions) {
  const cands = list.filter((s) => isGym(s) && !s.garminId && s.src !== 'garmin' && s.id !== g.id);
  const hit = cands.find((s) => near(s, g, SLACK));
  if (hit) return hit;
  const same = cands.filter((s) => dayKey(s.start) === dayKey(g.start));
  return same.length === 1 ? same[0] : null;
}
// Bij afronden van een workout: hoort er een Garmin-workout bij, dan gaat die erin op (hartslag, kcal, Garmin-nummer)
export async function absorbGarmin(session) {
  if (!isGym(session) || session.garminId) return session;
  const gs = S.sessions.filter((s) => garminOnly(s) && s.id !== session.id);
  const g = gs.find((x) => near(x, session, SLACK))
    || (() => { const d = gs.filter((x) => dayKey(x.start) === dayKey(session.start)); return d.length === 1 ? d[0] : null; })();
  if (!g) return session;
  Object.assign(session, withGarmin(session, g));
  await deleteSession(g.id); // niet negeren: het Garmin-nummer zit nu op de echte workout
  return session;
}
// Garmin-workouts die bij een (later of op een ander toestel) gelogde workout horen samenvoegen
async function absorbAll() {
  const merged = [];
  for (const g of S.sessions.filter(garminOnly)) {
    const own = ownGymFor(g);
    if (!own || own.garminId) continue;
    await putSession(withGarmin(own, g));
    await deleteSession(g.id);
    merged.push(own);
  }
  return merged;
}

// Verwijderde Garmin-training niet opnieuw ophalen
export async function ignoreGarmin(id) {
  if (!id) return;
  const list = [...((S.endu && S.endu.gIgnore) || []).filter((x) => x !== String(id)), String(id)].slice(-300);
  await E.enduSet({ gIgnore: list });
}

// Teruggezet uit het mapje Verwijderde workouts: weer een gewone Garmin-training
export async function unignoreGarmin(id) {
  const old = (S.endu && S.endu.gIgnore) || [];
  if (old.map(String).includes(String(id))) await E.enduSet({ gIgnore: old.filter((x) => String(x) !== String(id)) });
}

// Vanaf wanneer trainingen meetellen: de eerste keer vastgelegd (begin van het schema, hoogstens 28 dagen terug)
function floorTs() {
  const s = gState();
  if (s.floor) return s.floor;
  const today = startOfDay(Date.now());
  const plan = E.enduOn() ? E.activePlan() : null;
  const ps = plan && E.isISO(plan.start) ? startOfDay(new Date(plan.start + 'T12:00').getTime()) : 0;
  const floor = Math.max(addDays(today, -28), ps || addDays(today, -14));
  gSet({ floor });
  return floor;
}

async function addActivities(list) {
  const floor = floorTs();
  const have = new Set(S.sessions.filter((x) => x.garminId).map((x) => String(x.garminId)));
  const ign = new Set(((S.endu && S.endu.gIgnore) || []).map(String));
  // Zelf ingevoerd (zonder Garmin-nummer), zelfde sport en dag: dat is dezelfde training
  const own = new Set(S.sessions.filter((x) => x.kind === 'cardio' && !x.garminId).map((x) => x.sport + '|' + dayKey(x.start)));
  const fresh = list
    .map((a) => ({ a, sp: gSport(a) }))
    .filter((x) => x.sp && x.a.activityId && !have.has(String(x.a.activityId)) && !ign.has(String(x.a.activityId)))
    .map((x) => toSession(x.a, x.sp))
    .filter((x) => x.start >= floor && x.end - x.start >= 5 * 60000 && !own.has(x.sport + '|' + dayKey(x.start)))
    .sort((a, b) => a.start - b.start);
  const added = [];
  for (const s of fresh) {
    const m = E.openMatch(s.sport, s.start, (s.end - s.start) / 60000);
    // Alleen koppelen als hij minstens de helft van de geplande tijd duurde
    if (m && (!m.sess.minutes || (s.end - s.start) / 60000 >= m.sess.minutes * 0.5)) {
      s.ep = E.epKey(m.plan.id, m.sess.id);
      s.goal = E.epGoal(m.sess);
      if ((S.endMarks || {})[s.ep]) await E.setMark(m.plan.id, m.sess.id, null);
    } else if (!importAll()) {
      continue;
    }
    await putSession(s);
    added.push(s);
  }
  // Krachttraining: bij een eigen workout voegen, of als losse workout (als er een workout gepland stond, of je alles ophaalt)
  const merged = [];
  const strength = list
    .filter((a) => a && a.activityId && gStrength(a) && !have.has(String(a.activityId)) && !ign.has(String(a.activityId)))
    .map(toGym)
    .filter((g) => g.start >= floor && g.end - g.start >= 5 * 60000)
    .sort((a, b) => a.start - b.start);
  for (const g of strength) {
    const own = ownGymFor(g);
    if (own) {
      await putSession(withGarmin(own, g));
      merged.push(own);
      continue;
    }
    if (!importAll() && !planFor(g.start).items.some((it) => it.t === 'tpl')) continue;
    await putSession(g);
    added.push(g);
  }
  added.merged = merged;
  return added;
}

let busy = null;
// Leest het postvak. Geeft de toegevoegde sessies terug (of null als er niets te doen was).
export function syncGarmin({ manual = false } = {}) {
  if (!connected() || !cloud.loggedIn()) return Promise.resolve(null);
  if (busy) return busy;
  const s0 = gState();
  if (!manual && Date.now() - (s0.last || 0) < AUTO_MS) return Promise.resolve(null);
  busy = (async () => {
    gSet({ last: Date.now() }); // ook bij een fout niet meteen opnieuw proberen
    const absorbed = await absorbAll().catch(() => []);
    const rows = await cloud.rest('/rest/v1/garmin_inbox?select=id,kind,payload,created_at&order=id.asc&limit=60');
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) {
      if (manual || Date.now() - (s0.statusAt || 0) > STATUS_MS) await refreshStatus().catch(() => {});
      if (absorbed.length) { const r = []; r.merged = absorbed; return r; }
      return manual ? [] : null;
    }
    // Activiteiten uit alle afleveringen samen (dubbele eruit)
    const byId = new Map();
    for (const r of list) {
      if (r.kind !== 'acts' || !Array.isArray(r.payload)) continue;
      for (const a of r.payload) if (a && a.activityId) byId.set(String(a.activityId), a);
    }
    const added = await addActivities([...byId.values()]);
    added.merged = [...absorbed, ...(added.merged || [])];
    // Herstel: de nieuwste HRV en het nieuwste dagoverzicht
    const newest = (k) => [...list].reverse().find((r) => r.kind === k);
    const h = newest('hrv');
    const d = newest('daily');
    if (h || d) applyRecovery(h ? h.payload : null, d ? d.payload : null);
    const ld = Math.max(lastDrop(), ...list.map((r) => Date.parse(r.created_at) || 0));
    gSet({ lastDrop: ld, since: Date.now() });
    // Verwerkte rijen weg; de nieuwste HRV en dagoverzicht blijven staan voor een ander toestel
    const keep = new Set([h && h.id, d && d.id].filter(Boolean));
    const del = list.map((r) => r.id).filter((id) => !keep.has(id));
    if (del.length) {
      await cloud.rest('/rest/v1/garmin_inbox?id=in.(' + del.join(',') + ')', { method: 'DELETE' }).catch(() => {});
    }
    return added;
  })().finally(() => { busy = null; });
  return busy;
}

// Ongedaan maken van een ophaalronde: weg, en niet opnieuw ophalen
export async function undoAdded(list) {
  for (const s of list) {
    await deleteSession(s.id);
  }
  const ids = list.map((s) => String(s.garminId));
  const keep = ((S.endu && S.endu.gIgnore) || []).filter((x) => !ids.includes(x));
  await E.enduSet({ gIgnore: [...keep, ...ids].slice(-300) });
}

// Tekst voor een melding na het ophalen
export function addedText(list) {
  const linked = list.filter((s) => s.ep).length;
  if (list.length === 1) return linked ? t('gAdded1Linked') : t('gAdded1');
  return linked ? t('gAddedNLinked', { n: list.length, k: linked }) : t('gAddedN', { n: list.length });
}

// ---------- Herstel-check ----------
let rec = null; // { date, at, hrv, lo, hi, status, rhr, rhrAvg }
export const recoveryCached = () => {
  if (!rec) {
    try { rec = JSON.parse(localStorage.getItem(LS + '-rec')) || null; } catch (e) { rec = null; }
  }
  return rec && rec.date === dayKey(Date.now()) ? rec : null;
};

// hrv: [{calendarDate, lastNightAvg, status, lo, hi}], daily: [{calendarDate, rhr}] (ingekort door garmin_drop)
function applyRecovery(hrv, daily) {
  const now = Date.now();
  const today = dayKey(now);
  const old = recoveryCached() || {};
  const hs = (Array.isArray(hrv) ? hrv : []).find((x) => x && x.calendarDate === today) || null;
  const days = Array.isArray(daily) ? daily : [];
  const rhrOf = (x) => Number(x && x.rhr) || null;
  const td = days.find((x) => x && x.calendarDate === today);
  const prev = days.filter((x) => x && x.calendarDate < today).map(rhrOf).filter(Boolean).slice(-7);
  rec = {
    date: today,
    at: now,
    hrv: hs ? Number(hs.lastNightAvg) || null : hrv ? null : old.hrv || null,
    lo: hs ? Number(hs.lo) || null : hrv ? null : old.lo || null,
    hi: hs ? Number(hs.hi) || null : hrv ? null : old.hi || null,
    status: hs ? String(hs.status || '') : hrv ? '' : old.status || '',
    rhr: daily ? rhrOf(td) : old.rhr || null,
    rhrAvg: daily ? (prev.length >= 3 ? Math.round(prev.reduce((a, b) => a + b, 0) / prev.length) : null) : old.rhrAvg || null,
  };
  try { localStorage.setItem(LS + '-rec', JSON.stringify(rec)); } catch (e) { /* niets */ }
}

// Oordeel: 'ok' | 'warn' | null (geen gegevens), met redenen
export function recoveryVerdict(r) {
  if (!r || (!r.hrv && !r.rhr)) return null;
  const why = [];
  const hrvLow = r.hrv && ((r.lo && r.hrv < r.lo) || /LOW|POOR/.test(r.status));
  const rhrHigh = r.rhr && r.rhrAvg && r.rhr >= r.rhrAvg + 5;
  if (hrvLow) why.push(r.lo ? t('gRecHrvLow', { n: r.hrv, lo: r.lo, hi: r.hi }) : t('gRecHrvLowS', { n: r.hrv }));
  if (rhrHigh) why.push(t('gRecRhrHigh', { n: r.rhr, avg: r.rhrAvg }));
  return { k: hrvLow || rhrHigh ? 'warn' : 'ok', why };
}
