// Garmin-koppeling (1.20.0) via Garmin's Personal API.
// - De persoonlijke API-sleutel blijft op dit toestel (localStorage 'gymbie-garmin'): niet in de sync,
//   niet in back-ups. Hij gaat alleen mee naar onze Edge Function 'gymbie-garmin' (een doorgeefluik dat niets
//   bewaart) om bij Garmin een toegangstoken van 24 uur op te halen. Dat token bewaren we hier ook.
// - Hardlopen, fietsen en zwemmen uit Garmin worden gewone cardiosessies (src:'garmin', garminId), en worden
//   afgevinkt in het duurschema als ze bij een open training passen.
// - Verwijderde Garmin-trainingen komen niet terug: hun id staat in S.endu.gIgnore (synct mee).
// - Herstel-check: HRV van afgelopen nacht + rusthartslag t.o.v. de 7 dagen ervoor.
import { S, putSession, deleteSession } from './store.js';
import * as cloud from './cloud.js';
import { uid, addDays, startOfDay, DAY } from './util.js';
import { dayKey } from './plan.js';
import { t } from './i18n.js';
import * as E from './endu.js';

const LS = 'gymbie-garmin';
const FN = '/functions/v1/gymbie-garmin';
const AUTO_MS = 15 * 60 * 1000; // vanzelf ophalen hoogstens eens per kwartier

// ---------- Opslag op dit toestel ----------
export function gState() {
  try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; }
}
function gSave(o) {
  try { localStorage.setItem(LS, JSON.stringify(o)); } catch (e) { /* privémodus */ }
}
export const gSet = (patch) => gSave({ ...gState(), ...patch });
export const connected = () => !!gState().key;
export const recoveryOn = () => connected() && gState().recovery !== false;
export const importAll = () => gState().all !== false;

// Sleutel verloopt binnen 7 dagen (als de gebruiker de looptijd heeft opgegeven)
export function keyExpiresSoon() {
  const s = gState();
  return !!(s.key && s.keyExp && s.keyExp - Date.now() < 7 * DAY);
}

class GError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fn = (body) => cloud.rest(FN, { method: 'POST', body });

// Foutcode → tekst voor de gebruiker
export function errText(e) {
  const c = e && e.code;
  if (c === 'key') return t('gErrKey');
  if (c === 'offline') return t('errOffline');
  if (c === 'busy') return t('gErrBusy');
  if (c === 'no_session' || c === 'login') return t('gErrLogin');
  if (e && e.status === 404) return t('gErrServer');
  return t('gErrGarmin');
}

// ---------- Koppelen ----------
export async function connect(key, keyDays) {
  if (!cloud.loggedIn()) throw new GError('login');
  const k = String(key || '').trim();
  if (!k) throw new GError('key');
  const r = await fn({ op: 'token', key: k });
  const old = gState(); // bij een nieuwe sleutel: keuzes en ophaalmoment houden
  gSave({
    key: k,
    token: r.token,
    exp: r.exp ? r.exp * 1000 : Date.now() + 23 * 3600e3,
    keyExp: keyDays ? Date.now() + keyDays * DAY : null,
    since: old.since || null,
    last: 0,
    all: old.all !== false,
    recovery: old.recovery !== false,
  });
}
export function disconnect() {
  try { localStorage.removeItem(LS); localStorage.removeItem(LS + '-rec'); } catch (e) { /* niets */ }
  rec = null;
}

async function garminToken(force) {
  const s = gState();
  if (!s.key) throw new GError('nokey');
  if (!force && s.token && s.exp - Date.now() > 3600e3) return s.token;
  try {
    const r = await fn({ op: 'token', key: s.key });
    gSet({ token: r.token, exp: r.exp ? r.exp * 1000 : Date.now() + 23 * 3600e3, keyBad: false });
    return r.token;
  } catch (e) {
    if (e.code === 'key') gSet({ keyBad: true, token: null });
    throw e;
  }
}

async function gget(path, query) {
  let tok = await garminToken(false);
  try {
    return (await fn({ op: 'get', token: tok, path, query })).data;
  } catch (e) {
    if (e.code !== 'token') throw e;
    tok = await garminToken(true);
    return (await fn({ op: 'get', token: tok, path, query })).data;
  }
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

// Verwijderde Garmin-training niet opnieuw ophalen
export async function ignoreGarmin(id) {
  if (!id) return;
  const list = [...((S.endu && S.endu.gIgnore) || []).filter((x) => x !== String(id)), String(id)].slice(-300);
  await E.enduSet({ gIgnore: list });
}

let busy = null;
// Haalt nieuwe runs/ritten/zwemtrainingen op. Geeft de toegevoegde sessies terug (of null als er niets te doen was).
export function syncGarmin({ manual = false } = {}) {
  if (!connected() || !cloud.loggedIn()) return Promise.resolve(null);
  if (busy) return busy;
  const s0 = gState();
  if (!manual && Date.now() - (s0.last || 0) < AUTO_MS) return Promise.resolve(null);
  busy = (async () => {
    const today = startOfDay(Date.now());
    let from;
    if (s0.since) {
      from = addDays(startOfDay(s0.since), -3);
    } else {
      // Eerste keer: vanaf het begin van de huidige schemaweek-reeks, hoogstens 28 dagen terug
      const plan = E.enduOn() ? E.activePlan() : null;
      const ps = plan && E.isISO(plan.start) ? startOfDay(new Date(plan.start + 'T12:00').getTime()) : 0;
      from = Math.max(addDays(today, -28), ps || addDays(today, -14));
    }
    gSet({ last: Date.now() }); // ook bij een fout niet meteen opnieuw proberen
    const list = await gget('/activitylist-service/activities/search/activities', {
      start: '0', limit: '60', startDate: dayKey(from), endDate: dayKey(today),
    });
    const have = new Set(S.sessions.filter((x) => x.garminId).map((x) => String(x.garminId)));
    const ign = new Set(((S.endu && S.endu.gIgnore) || []).map(String));
    // Zelf ingevoerd (zonder Garmin-nummer), zelfde sport en dag: dat is dezelfde training
    const own = new Set(S.sessions.filter((x) => x.kind === 'cardio' && !x.garminId).map((x) => x.sport + '|' + dayKey(x.start)));
    const fresh = (Array.isArray(list) ? list : [])
      .map((a) => ({ a, sp: gSport(a) }))
      .filter((x) => x.sp && x.a.activityId && !have.has(String(x.a.activityId)) && !ign.has(String(x.a.activityId)))
      .map((x) => toSession(x.a, x.sp))
      .filter((x) => x.start > 0 && x.end - x.start >= 5 * 60000 && !own.has(x.sport + '|' + dayKey(x.start)))
      .sort((a, b) => a.start - b.start);
    const added = [];
    for (const s of fresh) {
      const m = E.openMatch(s.sport, s.start);
      // Alleen koppelen als hij minstens de helft van de geplande tijd duurde
      if (m && (!m.sess.minutes || (s.end - s.start) / 60000 >= m.sess.minutes * 0.5)) {
        s.ep = E.epKey(m.plan.id, m.sess.id);
        s.goal = `${t('enWeekN', { n: m.sess.week.n })} · ${E.minsTxt(m.sess)} min`;
        if ((S.endMarks || {})[s.ep]) await E.setMark(m.plan.id, m.sess.id, null);
      } else if (!importAll()) {
        continue;
      }
      await putSession(s);
      added.push(s);
    }
    gSet({ since: Date.now(), keyBad: false });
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
let recBusy = null;
export function loadRecovery({ force = false } = {}) {
  if (!recoveryOn() || !cloud.loggedIn()) return Promise.resolve(null);
  const c = recoveryCached();
  if (!force && c && Date.now() - c.at < 3 * 3600e3 && (c.hrv || c.rhr)) return Promise.resolve(c);
  if (!force && c && Date.now() - c.at < 20 * 60e3) return Promise.resolve(c); // nog niets bekend: niet te vaak vragen
  if (recBusy) return recBusy;
  recBusy = (async () => {
    const now = Date.now();
    const today = dayKey(now);
    const [h, d] = await Promise.all([
      gget(`/hrv-service/hrv/daily/${dayKey(addDays(startOfDay(now), -1))}/${today}`),
      gget('/usersummary-service/v2/dailysummaries', { startDate: dayKey(addDays(startOfDay(now), -7)), endDate: today }),
    ]);
    const hs = ((h && h.hrvSummaries) || []).find((x) => x.calendarDate === today) || null;
    const days = (d && Array.isArray(d.data) ? d.data : []);
    const rhrOf = (x) => Number(x && x.heartRate && x.heartRate.restingValue) || null;
    const td = days.find((x) => x.calendarDate === today);
    const prev = days.filter((x) => x.calendarDate !== today).map(rhrOf).filter(Boolean);
    rec = {
      date: today,
      at: now,
      hrv: hs ? Number(hs.lastNightAvg) || null : null,
      lo: hs && hs.baseline ? Number(hs.baseline.balancedLow) || null : null,
      hi: hs && hs.baseline ? Number(hs.baseline.balancedUpper) || null : null,
      status: hs ? String(hs.status || '') : '',
      rhr: rhrOf(td),
      rhrAvg: prev.length >= 3 ? Math.round(prev.reduce((a, b) => a + b, 0) / prev.length) : null,
    };
    try { localStorage.setItem(LS + '-rec', JSON.stringify(rec)); } catch (e) { /* niets */ }
    return rec;
  })().finally(() => { recBusy = null; });
  return recBusy;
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
