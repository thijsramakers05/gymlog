// Gymbie op het Garmin-horloge (1.29.0). De horloge-app zelf staat in garmin-app/ (gaat niet online).
// - Heen: Gymbie zet de workouts klaar met de gewichten van de vorige keer, plus wat er de komende 7 dagen gepland
//   staat. Het horloge haalt ze op bij openen. Alleen versturen als er iets is veranderd (rev = kort nummer van de inhoud).
// - Terug: het horloge levert een afgeronde workout af in een postvak (zie supabase/watch.sql). Gymbie maakt er een
//   gewone workout van (src:'watch'), met records en hartslag.
// - Aan/uit staat in S.endu.wOn (synct mee, dus ook op een ander toestel).
// - Gewichten en stappen gaan als hele grammen heen en weer, dan kan er niets verspringen door afronding.
import { S, putSession } from './store.js';
import * as cloud from './cloud.js';
import { uid, addDays, startOfDay } from './util.js';
import { dayInfo, dayKey, isCardio } from './plan.js';
import {
  exName, gymName, gymById, restFor, stepFor, eqOf, itemCable, sortedTpls, resolveEx, SET_TYPES,
} from './logic.js';
import { makeItem, buildSession, checkAll } from './views/workout.js';
import { absorbGarmin, withHr } from './garmin.js';
import { enduSet } from './endu.js';
import { t } from './i18n.js';

const LS = 'gymbie-watch';
const DAYS = 7;          // zoveel dagen planning gaat mee
const MAX_TPL = 25;      // hoogstens zoveel workouts, oefeningen en sets naar het horloge
const MAX_EX = 25;
const MAX_SETS = 15;
const PAGE = 3000;       // grootte van een stuk (tekens): een horloge kan geen grote antwoorden aan
const EVERY_MS = 20000;  // vanzelf in het postvak kijken hoogstens eens per 20 seconden

export function wState() {
  try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; }
}
export const wSet = (patch) => { try { localStorage.setItem(LS, JSON.stringify({ ...wState(), ...patch })); } catch (e) { /* privémodus */ } };
export const watchOn = () => !!(S.endu && S.endu.wOn);
// Heel getal binnen de grenzen, anders null
const int = (v, lo, hi) => { const n = Math.round(Number(v)); return v != null && Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

// ---------- Naar het horloge ----------
// Alleen tekens die het horloge kan tonen (geen emoji)
const clean = (s, n) => String(s || '').replace(/[^\u0020-\u024F\u2013\u2019]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// Leeg is -1 (in beide richtingen)
const gram = (kg) => (kg == null || !Number.isFinite(+kg) ? -1 : Math.round(+kg * 1000));

function planWorkout(tpl) {
  const gid = tpl.gymId || S.settings.gymId || null;
  const x = tpl.items.slice(0, MAX_EX).map((ti) => {
    const it = makeItem(resolveEx(tpl, ti, gid), gid, ti.sets, ti);
    const eq = eqOf(it.exerciseId, it);
    const st = itemCable(it) ? it.station : null;
    return {
      i: ti.id,
      e: it.exerciseId,
      n: clean(exName(it.exerciseId), 40) || '?',
      s: gram(stepFor(it.exerciseId, gid, eq, st)) || 2500,
      r: Math.round(restFor(it.exerciseId)) || 120,
      ...(it.equip ? { m: it.equip } : {}),
      ...(st ? { c: st } : {}),
      q: it.sets.slice(0, MAX_SETS).map((s) => [s.type, gram(s.kg), int(s.reps, 1, 99) || -1, ...(s.plus ? [s.plus] : [])]),
    };
  }).filter((it) => it.q.length);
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
  const pages = [];
  let size = PAGE;
  for (const w of list) {
    const n = JSON.stringify(w).length;
    if (size + n > PAGE) { pages.push([]); size = 0; }
    pages[pages.length - 1].push(w);
    size += n;
  }
  return { rev: hash(JSON.stringify([1, days, list])), days, pages, count: list.length };
}

export async function pushPlan({ force = false } = {}) {
  if (!watchOn() || !cloud.loggedIn()) return false;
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
  wSet({ rev: null, seen: null });
  if (watchOn()) await enduSet({ wOn: false });
}

// ---------- Koppelen ----------
export async function status() {
  const r = await cloud.rpc('watch_status');
  const seen = r && r.last_seen ? Date.parse(r.last_seen) || 0 : 0;
  wSet({ allowed: !!(r && r.allowed), seen });
  if (r && r.paired) {
    if (!watchOn()) await enduSet({ wOn: true });
    if (r.rev !== wState().rev) wSet({ rev: null }); // de server heeft iets anders: straks opnieuw versturen
  } else if (r) await unpaired();
  return r;
}

export async function pair(code) {
  const r = await cloud.rpc('watch_confirm', { p_code: String(code || '') });
  const state = r && r.state;
  if (state === 'paired') {
    await enduSet({ wOn: true });
    wSet({ rev: null, seen: 0 });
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
        supersetId: ti ? ti.supersetId || null : null,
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
    src: 'watch', hr: int(p.hr, 30, 250), hrMax: int(p.hm, 30, 250), kcal: int(p.kc, 1, 9999),
  };
}

const setCount = (s) => s.items.reduce((n, it) => n + it.sets.length, 0);
const fingerprint = (s) => s.items.flatMap((it) => it.sets.map((x) => `${it.exerciseId}|${x.kg || 0}|${x.reps}`)).sort().join();
// Dezelfde workout ook op de telefoon gelogd: tegelijk, of dezelfde workout op dezelfde dag
const twinOf = (s) => S.sessions.find((x) => !isCardio(x) && !x.imported && x.src !== 'watch' && x.id !== s.id && x.items && x.items.length
  && ((x.start < s.end && (x.end || x.start) > s.start) || (x.templateId && x.templateId === s.templateId && dayKey(x.start) === dayKey(s.start)))) || null;

// ask({ name, phone, watch }) → 'watch' | 'phone' | 'both' | null (later vragen)
async function importOne(p, ask) {
  const id = 'w' + String((p && p.id) || '').slice(0, 40);
  if (!p || S.sessions.some((x) => x.id === id)) return { done: true };
  let s = toWatchSession(p, id);
  if (!s) return { done: true };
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
export function syncWatch(ask, { manual = false } = {}) {
  if (!watchOn() || !cloud.loggedIn()) return Promise.resolve([]);
  if (busy) return busy;
  busy = (async () => {
    const out = [];
    if (manual || Date.now() - last > EVERY_MS) {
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
