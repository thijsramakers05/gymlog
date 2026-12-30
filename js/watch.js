// Gymbie op het Garmin-horloge (1.29.0). De horloge-app zelf staat in garmin-app/ (gaat niet online).
// - Heen: Gymbie zet de workouts klaar met de gewichten van de vorige keer, plus wat er de komende 7 dagen gepland
//   staat. Het horloge haalt ze op bij openen. Alleen versturen als er iets is veranderd (rev = kort nummer van de inhoud).
//   Sinds 1.31.0 ook een lijst oefeningen om op het horloge naar te wisselen.
// - Terug: het horloge levert een afgeronde workout af in een postvak (zie supabase/watch.sql). Gymbie maakt er een
//   gewone workout van (src:'watch'), met records en hartslag.
// - Samen trainen (1.31.0): zie live.js. Hier alleen het verwerken van het pakketje aan het eind.
// - Aan/uit staat in S.endu.wOn (synct mee, dus ook op een ander toestel).
// - Gewichten en stappen gaan als hele grammen heen en weer, dan kan er niets verspringen door afronding.
import { S, putSession } from './store.js';
import * as cloud from './cloud.js';
import { uid, addDays, startOfDay } from './util.js';
import { dayInfo, dayKey, isCardio } from './plan.js';
import { gymName, gymById, sortedTpls, resolveEx, lastByExercise, SET_TYPES, cardioItem } from './logic.js';
import { MUSCLES } from './library.js';
import { makeItem, buildSession, checkAll, remoteDone } from './views/workout.js';
import { watchOn, clean, gram, kgOf, int, exVal, tidyIds, stillRuns } from './live.js';
import { absorbGarmin, withHr } from './garmin.js';
import { enduSet } from './endu.js';
import { t } from './i18n.js';

export { watchOn };

const LS = 'gymbie-watch';
const DAYS = 7;          // zoveel dagen planning gaat mee
const MAX_TPL = 25;      // hoogstens zoveel workouts, oefeningen en sets naar het horloge
const MAX_EX = 25;
const MAX_SETS = 15;
const PAGE = 3000;       // grootte van een stuk (tekens): een horloge kan geen grote antwoorden aan
const PER_GROUP = 8;     // zoveel oefeningen per spiergroep om naar te wisselen
const EVERY_MS = 20000;  // vanzelf in het postvak kijken hoogstens eens per 20 seconden

export function wState() {
  try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; }
}
export const wSet = (patch) => { try { localStorage.setItem(LS, JSON.stringify({ ...wState(), ...patch })); } catch (e) { /* privémodus */ } };

// ---------- Naar het horloge ----------
const setVal = (s) => [s.type, gram(s.kg), int(s.reps, 1, 99) || -1, ...(s.plus ? [s.plus] : [])];

function planWorkout(tpl) {
  const gid = tpl.gymId || S.settings.gymId || null;
  // k = nummer van de oefening bij samen trainen, als dat anders is dan in het schema (zie tidyIds in live.js)
  // Cardio blijft op de telefoon (1.35.0): het horloge kent geen blokken met tijd en snelheid
  const x = tidyIds(tpl.items.map((ti) => makeItem(resolveEx(tpl, ti, gid), gid, ti.sets, ti))).filter((it) => !cardioItem(it)).slice(0, MAX_EX).map((it) => ({
    i: it.tplItemId,
    ...(it.id !== it.tplItemId ? { k: it.id } : {}),
    ...exVal(it, gid),
    ...(it.supersetId ? { u: it.supersetId } : {}),
    q: it.sets.slice(0, MAX_SETS).map(setVal),
  })).filter((it) => it.q.length);
  return { i: tpl.id, n: clean(tpl.name, 40) || 'Workout', g: gid || '', gn: clean(gymName(gid), 40), x };
}

// Geplande workouts per dag die nog open staan (bij een keuzedag alle opties die nog over zijn)
function plannedIds(ts) {
  return dayInfo(ts).items.filter((r) => !r.s)
    .flatMap((r) => (r.choice ? r.left : [{ it: r.it }]))
    .filter((o) => o.it.t === 'tpl')
    .map((o) => o.it.id);
}

function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + '.' + s.length.toString(36);
}

function pagesOf(list) {
  const pages = [];
  let size = PAGE;
  for (const w of list) {
    const n = JSON.stringify(w).length;
    if (size + n > PAGE) { pages.push([]); size = 0; }
    pages[pages.length - 1].push(w);
    size += n;
  }
  return pages;
}

export function buildPlan(now = Date.now()) {
  const today = startOfDay(now);
  const planned = Array.from({ length: DAYS }, (_, i) => { const d = addDays(today, i); return [dayKey(d), plannedIds(d)]; });
  const wanted = new Set(planned.flatMap(([, ids]) => ids));
  const gid = S.settings.gymId || null;
  // De workouts van deze gym (zoals op Training), plus wat er gepland staat bij een andere gym
  const tpls = sortedTpls().filter((x) => x.items.length && (!x.gymId || x.gymId === gid || wanted.has(x.id)));
  const list = [...tpls.filter((x) => wanted.has(x.id)), ...tpls.filter((x) => !wanted.has(x.id))].slice(0, MAX_TPL)
    .sort((a, b) => tpls.indexOf(a) - tpls.indexOf(b))
    .map(planWorkout).filter((w) => w.x.length);
  const at = new Map(list.map((w, i) => [w.i, i]));
  const days = {};
  for (const [k, ids] of planned) {
    const idx = [...new Set(ids)].map((id) => at.get(id)).filter((i) => i != null);
    if (idx.length) days[k] = idx;
  }
  return { rev: hash(JSON.stringify([2, days, list])), days, pages: pagesOf(list), count: list.length };
}

// Oefeningen om op het horloge naar te wisselen: per spiergroep een paar, wat je laatst deed eerst.
// Met de sets van de vorige keer in deze gym.
export function buildLib() {
  const gid = S.settings.gymId || null;
  const at = new Map([...lastByExercise().keys()].map((id, i) => [id, i]));
  const rank = (e) => (at.has(e.id) ? at.get(e.id) : 1e6);
  const list = MUSCLES.filter((m) => m !== 'cardio').flatMap((m) => S.exercises.filter((e) => (e.muscle || 'other') === m)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, PER_GROUP)
    .map((e) => {
      const it = makeItem(e.id, gid, null, null);
      return { ...exVal(it, gid), q: it.sets.slice(0, 6).map(setVal) };
    }));
  return { rev: hash(JSON.stringify([1, list])), pages: pagesOf(list), count: list.length };
}

async function pushLib(force) {
  const p = buildLib();
  const mark = cloud.myId() + ':' + p.rev;
  if (!force && wState().lib === mark) return;
  const r = await cloud.rpc('watch_lib_set', { p_rev: p.rev, p_pages: p.pages });
  if (r && r.state === 'set') wSet({ lib: mark });
}

export async function pushPlan({ force = false } = {}) {
  if (!watchOn() || !cloud.loggedIn()) return false;
  await pushLib(force).catch((e) => console.warn('wissellijst', e)); // kan wachten, de workouts niet
  const p = buildPlan();
  const s = wState();
  if (!force && s.rev === p.rev && s.user === cloud.myId()) return false;
  const r = await cloud.rpc('watch_plan_set', { p_rev: p.rev, p_days: p.days, p_pages: p.pages });
  if (!r || r.state !== 'set') { await unpaired(); return false; }
  wSet({ rev: p.rev, user: cloud.myId(), count: p.count });
  return true;
}

// Op een ander toestel ontkoppeld
async function unpaired() {
  wSet({ rev: null, lib: null, seen: null });
  if (watchOn()) await enduSet({ wOn: false });
}

// ---------- Koppelen ----------
export async function status() {
  const r = await cloud.rpc('watch_status');
  const seen = r && r.last_seen ? Date.parse(r.last_seen) || 0 : 0;
  wSet({ seen });
  if (r && r.paired) {
    if (!watchOn()) await enduSet({ wOn: true });
    if (r.rev !== wState().rev) wSet({ rev: null, lib: null }); // de server heeft iets anders: straks opnieuw versturen
  } else if (r) await unpaired();
  return r;
}

// ok: toestemming dat het horloge trainingen en hartslag stuurt (1.34.0). Zonder toestemming koppelt de database niet.
export async function pair(code, ok) {
  const r = await cloud.rpc('watch_confirm', { p_code: String(code || ''), p_ok: !!ok });
  const state = r && r.state;
  if (state === 'paired') {
    await enduSet({ wOn: true });
    wSet({ rev: null, lib: null, seen: 0 });
    await pushPlan({ force: true });
  }
  return state || 'error';
}

export async function unpair() {
  await cloud.rpc('watch_revoke');
  await unpaired();
}

// ---------- Terug van het horloge ----------
const str = (v, n) => (typeof v === 'string' && v ? v.slice(0, n) : null);

// Pakketje van het horloge → sessie. id: vast nummer, zodat twee keer ontvangen nooit een dubbele geeft.
export function toWatchSession(p, id) {
  const tpl = S.templates.find((x) => x.id === p.w) || null;
  const start = int(p.a, 1e9, 1e11);
  const end = int(p.b, 1e9, 1e11);
  if (!start || !Array.isArray(p.x)) return null;
  const gymId = str(p.g, 60);
  const w = {
    id,
    templateId: str(p.w, 60),
    name: tpl ? tpl.name : str(p.n, 60) || t('gStrengthName'),
    gymId: gymId && gymById(gymId) ? gymId : null,
    start: start * 1000,
    items: p.x.filter((x) => x && str(x.e, 120) && Array.isArray(x.q)).map((x) => {
      const ti = tpl && tpl.items.find((y) => y.id === x.i);
      return {
        id: uid(),
        exerciseId: x.e.slice(0, 120),
        supersetId: ti ? ti.supersetId || null : str(x.u, 60),
        equip: str(x.m, 30),
        station: str(x.c, 60),
        sets: x.q.filter((q) => Array.isArray(q) && int(q[2], 1, 999)).slice(0, 60).map((q) => {
          const g = int(q[1], 0, 1000000);
          return { id: uid(), type: SET_TYPES.includes(q[0]) ? q[0] : 'n', kg: g == null ? null : g / 1000, reps: int(q[2], 1, 999), plus: int(q[3], 0, 2) || 0, done: false, note: '' };
        }),
      };
    }).filter((it) => it.sets.length),
  };
  if (!w.items.length) return null;
  checkAll(w);
  return {
    ...buildSession(w, end && end >= start && end - start <= 86400 ? end * 1000 : w.start),
    src: 'watch', ...packHr(p),
  };
}

// Zonder cardio: die staat nooit op het horloge
const setCount = (s) => s.items.reduce((n, it) => n + it.sets.filter((x) => x.type !== 'c').length, 0);
const fingerprint = (s) => s.items.flatMap((it) => it.sets.filter((x) => x.type !== 'c').map((x) => `${it.exerciseId}|${x.kg || 0}|${x.reps}`)).sort().join();
// Dezelfde workout ook op de telefoon gelogd: tegelijk, of dezelfde workout op dezelfde dag
const twinOf = (s) => S.sessions.find((x) => !isCardio(x) && !x.imported && x.src !== 'watch' && x.id !== s.id && x.items && x.items.length
  && ((x.start < s.end && (x.end || x.start) > s.start) || (x.templateId && x.templateId === s.templateId && dayKey(x.start) === dayKey(s.start)))) || null;

// ---------- Samen getraind ----------
// Pakketjes van een gedeelde training hebben lid (nummer van de training), en per set een nummer en de tijd:
// q = [soort, gram, herhalingen, plusjes, nummer, tijd]. z = 1: tussenstand nadat de horloge-app onverwacht stopte.
// Van elke afgeronde training onthouden we een paar dagen welke sets erin zitten. Stuurt het horloge later nog
// sets na (geen internet tijdens de training), dan komen alleen de ontbrekende erbij.
const LS_DONE = 'gymbie-live-done';
const lidOf = (p) => (p && typeof p.lid === 'string' && /^[A-Za-z0-9-]{4,34}$/.test(p.lid) ? p.lid : null);
const doneAll = () => { try { return JSON.parse(localStorage.getItem(LS_DONE)) || {}; } catch (e) { return {}; } };
function doneSet(lid, rec) {
  const all = doneAll();
  all[lid] = rec;
  for (const k in all) if (!all[k] || Date.now() - all[k].at > 3 * 864e5) delete all[k];
  try { localStorage.setItem(LS_DONE, JSON.stringify(all)); } catch (e) { /* privémodus */ }
}
export function rememberDone(w) {
  if (!w.lv) return;
  const m = w.lv.m || {};
  doneSet(w.id, {
    at: Date.now(),
    ids: w.items.flatMap((it) => it.sets.filter((s) => s.done).map((s) => s.id)),
    gone: Object.keys(m).filter((k) => k.startsWith('s:') && !m[k][1]).map((k) => k.slice(2)),
  });
}
const packSets = (p) => p.x.flatMap((x) => (x && Array.isArray(x.q)
  ? x.q.filter((q) => Array.isArray(q) && typeof q[4] === 'string' && int(q[2], 1, 999)).map((q) => ({ x, q })) : []));
export function packHr(p) {
  return { hr: int(p.hr, 30, 250), hrMax: int(p.hm, 30, 250), kcal: int(p.kc, 1, 9999) };
}

// Het pakketje van de training die hier nog openstaat
export async function packFor(lid) {
  const rows = await cloud.rpc('watch_inbox_list');
  const hit = (Array.isArray(rows) ? rows : []).find((r) => lidOf(r.payload) === lid && Array.isArray(r.payload.x) && !r.payload.z);
  return hit ? { id: hit.id, p: hit.payload } : null;
}
export const packDone = (id) => cloud.rpc('watch_inbox_done', { p_ids: [id] });

// Sets uit het pakketje die hier nog niet binnen waren, in de lopende workout zetten
export function packInto(w, p) {
  const m = (w.lv && w.lv.m) || {};
  let n = 0;
  for (const { x, q } of packSets(p)) {
    const [type, g, reps, plus, sid, at] = q;
    if (!int(at, 1e9, 1e11)) continue;
    let it = w.items.find((i) => i.sets.some((s) => s.id === sid));
    let s = it && it.sets.find((y) => y.id === sid);
    if (s && s.done) continue;
    const own = m['s:' + sid];
    if (own && own[0] > at && !(own[1] && own[1][6])) continue; // hier later weggehaald of weer opengezet
    if (!s) {
      const xid = str(x.k, 60) || uid();
      it = w.items.find((i) => i.id === xid);
      if (!it) {
        if (!str(x.e, 120)) continue;
        it = {
          id: xid, exerciseId: x.e, origExId: x.e, tplItemId: str(x.i, 60), supersetId: str(x.u, 60),
          equip: str(x.m, 30), station: str(x.c, 60), note: '', sets: [],
        };
        w.items.push(it);
      }
      s = { id: sid, target: null, note: '' };
      it.sets.push(s);
    }
    Object.assign(s, { type: SET_TYPES.includes(type) ? type : 'n', kg: kgOf(g), reps: int(reps, 1, 999), plus: int(plus, 0, 2) || 0, done: true, doneAt: at * 1000 });
    remoteDone(it, s, w);
    n++;
  }
  return n;
}

// De workout staat al in de historie: hartslag erbij, en sets die nog ontbraken
async function mergeLate(have, p, lid) {
  const got = packHr(p);
  const s = { ...have };
  let hr = false;
  for (const k of ['hr', 'hrMax', 'kcal']) if (s[k] == null && got[k] != null) { s[k] = got[k]; hr = true; }
  let n = 0;
  const rec = doneAll()[lid];
  if (rec) {
    const known = new Set([...rec.ids, ...rec.gone]);
    const miss = packSets(p).filter(({ q }) => !known.has(q[4]));
    const extra = miss.length ? toWatchSession({ ...p, x: p.x.map((x) => ({ ...x, q: miss.filter((y) => y.x === x).map((y) => y.q) })) }, lid) : null;
    if (extra) {
      s.items = (s.items || []).map((it) => ({ ...it, sets: it.sets.slice() }));
      for (const it of extra.items) {
        const own = s.items.find((x) => x.exerciseId === it.exerciseId && (x.equip || null) === (it.equip || null) && (x.station || null) === (it.station || null));
        if (own) own.sets.push(...it.sets); else s.items.push(it);
      }
      n = miss.length;
      s.end = Math.max(s.end || 0, ...miss.map(({ q }) => (int(q[5], 1e9, 1e11) || 0) * 1000));
      doneSet(lid, { ...rec, ids: [...rec.ids, ...miss.map(({ q }) => q[4])] });
    }
  }
  if (!n && !hr) return { done: true };
  await putSession(s);
  return { done: true, session: s, sets: n, late: true };
}

// ask({ name, phone, watch }) → 'watch' | 'phone' | 'both' | null (later vragen)
async function importOne(p, ask) {
  if (!p) return { done: true };
  const lid = Array.isArray(p.x) ? lidOf(p) : null;
  const id = lid || 'w' + String(p.id || '').slice(0, 40);
  const have = S.sessions.find((x) => x.id === id);
  if (lid) {
    if (S.active && S.active.id === lid) return { done: false }; // staat hier nog open: zie views/live.js
    if (have) return mergeLate(have, p, lid);
    if ((S.trash || []).some((e) => e.data && e.data.id === lid)) return { done: true }; // hier al weggegooid
    if (p.z && await stillRuns(lid)) return { done: false }; // tussenstand, de training loopt nog
  }
  if (have) return { done: true };
  let s = toWatchSession(p, id);
  if (!s) return { done: true };
  if (lid) doneSet(lid, { at: Date.now(), ids: packSets(p).map(({ q }) => q[4]), gone: [] });
  const twin = twinOf(s);
  if (twin) {
    const choice = fingerprint(twin) === fingerprint(s) ? 'phone' : await ask({ name: s.name, phone: setCount(twin), watch: setCount(s) });
    if (!choice) return { done: false };
    if (choice === 'phone') {
      s = withHr(twin, s);
      await putSession(s);
      return { done: true, session: s, sets: setCount(s), merged: true };
    }
    if (choice === 'watch') {
      // Zelfde nummer als de workout op de telefoon: reacties en duimpjes blijven erbij staan
      s = { ...withHr(toWatchSession(p, twin.id), twin), ...(twin.garminId ? { garminId: twin.garminId } : {}) };
      s.items = [...s.items, ...twin.items.filter(cardioItem)]; // de loopband stond alleen op de telefoon
      await putSession(s);
      return { done: true, session: s, sets: setCount(s) };
    }
  }
  await absorbGarmin(s).catch(() => {});
  await putSession(s);
  return { done: true, session: s, sets: setCount(s) };
}

let busy = null;
let last = 0;
// Postvak lezen en daarna de workouts opnieuw klaarzetten. Geeft de verwerkte workouts terug.
export function syncWatch(ask, { manual = false, now = false } = {}) {
  if (!watchOn() || !cloud.loggedIn()) return Promise.resolve([]);
  if (busy) return busy;
  busy = (async () => {
    const out = [];
    if (manual || now || Date.now() - last > EVERY_MS) {
      last = Date.now();
      const rows = await cloud.rpc('watch_inbox_list');
      const ids = [];
      for (const r of Array.isArray(rows) ? rows : []) {
        const x = await importOne(r.payload, ask);
        if (x.done) ids.push(r.id);
        if (x.session) out.push(x);
      }
      if (ids.length) await cloud.rpc('watch_inbox_done', { p_ids: ids });
    }
    await pushPlan();
    return out;
  })().finally(() => { busy = null; });
  return busy;
}
