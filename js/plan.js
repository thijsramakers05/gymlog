// Planning en cardio.
// Routine = vast weekschema (ma–zo) of een cyclus (bijv. Push–Pull–Legs–Rust die steeds herhaalt).
// Eén routine is actief. Losse dagen kun je aanpassen zonder de routine te veranderen (S.planDays).
// Plan-item: { t: 'tpl', id } (een workout) of { t: 'cardio', sport, label? }, met opt: true = "of rust". Lege dag = rust.
// Cardio wordt opgeslagen als gewone sessie met kind 'cardio' (zonder oefeningen), zodat historie,
// vrienden, kudos en de voedingsdoelen er vanzelf mee werken.
import { S, persist } from './store.js';
import { uid, pad, DAY, startOfDay, addDays, weekStart, fmtNum, fmtBig } from './util.js';
import { t } from './i18n.js';

export const SPORTS = ['run', 'bike', 'swim'];
export const isCardio = (s) => !!s && s.kind === 'cardio';
export const sportOf = (s) => (s && SPORTS.includes(s.sport) ? s.sport : 'run');
export const sportName = (sp) => t('sport_' + (SPORTS.includes(sp) ? sp : 'run'));

// ---------- Datums ----------
export const dayKey = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const keyTs = (k) => {
  const [y, m, d] = String(k).split('-').map(Number);
  return y ? new Date(y, (m || 1) - 1, d || 1).getTime() : startOfDay(Date.now());
};
const dayDiff = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / DAY);
export const weekDays = (ws) => Array.from({ length: 7 }, (_, i) => addDays(ws, i));

// ---------- Routines ----------
export const activeRoutine = () => S.routines.find((r) => r.on) || null;
export const routineById = (id) => S.routines.find((r) => r.id === id);
const tplOf = (id) => S.templates.find((x) => x.id === id);

export function newRoutine(name) {
  const first = !S.routines.length;
  const today = dayKey(Date.now());
  const r = { id: uid(), name: name || t('routineDefName'), mode: 'week', days: [[], [], [], [], [], [], []], start: today, on: first };
  if (first) r.from = today;
  S.routines.push(r);
  persist('routines');
  return r;
}

// Deze routine gebruiken (id = null: geen routine). Een routine geldt vanaf de dag dat je hem aanzet,
// zodat eerdere dagen niet ineens als "gemist" verschijnen.
export function setActive(id) {
  const today = dayKey(Date.now());
  S.routines.forEach((r) => {
    const on = r.id === id;
    if (on && !r.on) r.from = today;
    r.on = on;
  });
  return persist('routines');
}

export function deleteRoutine(id) {
  S.routines = S.routines.filter((r) => r.id !== id);
  return persist('routines');
}

// Cyclus: lengte aanpassen (minimaal 2, maximaal 14 dagen)
export function setCycleLen(r, n) {
  n = Math.max(2, Math.min(14, n));
  while (r.days.length < n) r.days.push([]);
  r.days.length = n;
}

export function setMode(r, mode) {
  if (r.mode === mode) return;
  r.mode = mode;
  if (mode === 'week') {
    while (r.days.length < 7) r.days.push([]);
    r.days.length = 7;
  } else {
    // Van week naar cyclus: lege dagen achteraan weglaten (maar minstens 2 dagen)
    let n = r.days.length;
    while (n > 2 && !r.days[n - 1].length) n--;
    r.days.length = n;
    if (!r.start) r.start = dayKey(Date.now());
  }
}

function routineIndex(r, ts) {
  if (r.mode === 'cycle') {
    const n = r.days.length;
    if (!n) return -1;
    const d = dayDiff(keyTs(r.start || r.from || dayKey(Date.now())), ts);
    return ((d % n) + n) % n;
  }
  return (new Date(ts).getDay() + 6) % 7;
}
// Welke dag van de cyclus is het op ts (0-based)?
export const cycleDay = (r, ts) => routineIndex(r, ts);

export function routineItems(ts, r = activeRoutine()) {
  if (!r) return [];
  const i = routineIndex(r, ts);
  return i < 0 ? [] : r.days[i] || [];
}
// Dag vóór de routine aanstond: wel tonen wat er gepland zou staan, maar niet als "gemist"
const beforeRoutine = (ts) => { const r = activeRoutine(); return !!(r && r.from && startOfDay(ts) < keyTs(r.from)); };

const valid = (items) => (items || []).filter((it) => (it.t === 'tpl' ? !!tplOf(it.id) : it.t === 'cardio'));
const norm = (it) => {
  const o = it.t === 'tpl' ? { t: 'tpl', id: it.id } : { t: 'cardio', sport: SPORTS.includes(it.sport) ? it.sport : 'run', ...(it.label ? { label: it.label } : {}) };
  if (it.opt) o.opt = true;
  return o;
};
const same = (a, b) => JSON.stringify(a.map(norm)) === JSON.stringify(b.map(norm));

// Plan voor een dag: eigen aanpassing, anders de actieve routine
export function planFor(ts) {
  const o = S.planDays[dayKey(ts)];
  if (o) return { items: valid(o.items), custom: true, pre: false };
  return { items: valid(routineItems(ts)), custom: false, pre: beforeRoutine(ts) };
}

// Eén dag aanpassen. Gelijk aan de routine = de aanpassing weer weghalen.
export function setDay(ts, items) {
  const k = dayKey(ts);
  if (same(items, valid(routineItems(ts)))) delete S.planDays[k];
  else S.planDays[k] = { items: items.map(norm) };
  return persist('planDays');
}
export function resetDay(ts) {
  delete S.planDays[dayKey(ts)];
  return persist('planDays');
}
// Alles van deze dag naar een andere dag (komt bij wat daar al stond); deze dag wordt rust.
export function moveDay(from, to) {
  const a = planFor(from).items;
  const b = planFor(to).items;
  setDay(to, [...b, ...a]);
  return setDay(from, []);
}
export function swapDays(a, b) {
  const pa = planFor(a).items;
  const pb = planFor(b).items;
  setDay(a, pb);
  return setDay(b, pa);
}
// Oude aanpassingen (ouder dan 6 weken) opruimen
export function prunePlan() {
  const lim = dayKey(addDays(Date.now(), -42));
  let n = 0;
  for (const k of Object.keys(S.planDays)) if (k < lim) { delete S.planDays[k]; n++; }
  if (n) persist('planDays');
}
export const hasPlanning = () => !!activeRoutine() || Object.keys(S.planDays).some((k) => S.planDays[k].items.length);

export const itemName = (it) => (it.t === 'tpl' ? (tplOf(it.id) || { name: '?' }).name : it.label || sportName(it.sport));
export const itemIcon = (it) => (it.t === 'tpl' ? 'dumbbell' : SPORTS.includes(it.sport) ? it.sport : 'run');
export const itemTpl = (it) => (it.t === 'tpl' ? tplOf(it.id) : null);

// ---------- Gepland tegenover gedaan ----------
export function sessionsOn(ts) {
  const a = startOfDay(ts);
  const b = addDays(a, 1);
  return S.sessions.filter((s) => !s.imported && s.start >= a && s.start < b).sort((x, y) => x.start - y.start);
}
const exact = (it, s) => (it.t === 'tpl' ? !isCardio(s) && s.templateId === it.id : isCardio(s) && sportOf(s) === it.sport);
// Een andere krachttraining telt ook voor een geplande workout (bijv. een lege workout gestart)
const loose = (it, s) => it.t === 'tpl' && !isCardio(s);

// ---------- Optioneel ("Wielrennen of rust") ----------
// Dezelfde optionele training op meerdere dagen is samen één doel per week (bij een cyclus: per ronde),
// bijv. "Wielrennen 1× per week, op ma, do of za". Is het doel gehaald, dan worden de andere optionele
// dagen vanzelf rust. Een optionele dag telt nooit als gemist. Aantal per groep in routine.optN[key].
export const optKey = (it) => (it.t === 'tpl' ? 'tpl:' + it.id : 'cardio:' + it.sport);
const inGroup = (key, s) => (key.startsWith('tpl:') ? !isCardio(s) && s.templateId === key.slice(4) : isCardio(s) && 'cardio:' + sportOf(s) === key);
export function optTarget(key, r = activeRoutine()) {
  const n = r && r.optN ? Math.round(+r.optN[key]) : 0;
  return n >= 1 ? Math.min(14, n) : 1;
}
export function setOptTarget(r, key, n) {
  r.optN = { ...(r.optN || {}) };
  if (n > 1) r.optN[key] = Math.min(14, Math.round(n));
  else delete r.optN[key];
  if (!Object.keys(r.optN).length) delete r.optN;
}
// Optionele groepen in een routine: [{ key, it, days: [dagindex…], n }]
export function routineOptGroups(r) {
  const m = new Map();
  r.days.forEach((items, i) => valid(items).forEach((it) => {
    if (!it.opt) return;
    const k = optKey(it);
    if (!m.has(k)) m.set(k, { key: k, it, days: [] });
    const g = m.get(k);
    if (!g.days.includes(i)) g.days.push(i);
  }));
  return [...m.values()].map((g) => ({ ...g, n: Math.min(optTarget(g.key, r), g.days.length) }));
}
// De periode waarin een optioneel doel geldt: de week (ma–zo), of de cyclusronde
function periodOf(ts) {
  const r = activeRoutine();
  if (r && r.mode === 'cycle' && r.days.length) {
    const i = routineIndex(r, ts);
    return { ps: startOfDay(addDays(startOfDay(ts), -i)), len: r.days.length, per: 'cycle' };
  }
  return { ps: startOfDay(weekStart(ts)), len: 7, per: 'week' };
}

// Plan en trainingen van één dag aan elkaar koppelen. Eerst precies (dezelfde workout of sport),
// pas daarna "een andere krachttraining"; vaste onderdelen gaan voor optionele.
function matchDay(day) {
  const { items, custom, pre } = planFor(day);
  const done = sessionsOn(day);
  const used = new Set();
  const res = items.map((it, i) => ({ it, i, s: null, opt: !!it.opt }));
  const pass = (list, fn) => list.forEach((r) => {
    if (r.s) return;
    const s = done.find((x) => !used.has(x.id) && fn(r.it, x));
    if (s) { r.s = s; used.add(s.id); }
  });
  const fixed = res.filter((r) => !r.opt);
  const opts = res.filter((r) => r.opt);
  pass(fixed, exact); pass(opts, exact); pass(fixed, loose); pass(opts, loose);
  return { day, res, done, extra: done.filter((x) => !used.has(x.id)), custom, pre };
}

// Per optionele groep in een periode: kansen (optionele dagen), wanneer gedaan (hits) en het doel (n).
// Een training op een dag waar hij niet gepland stond telt ook mee.
function optGroups(days, per) {
  const m = new Map();
  for (const d of days) {
    for (const r of d.res) {
      if (!r.opt) continue;
      const k = optKey(r.it);
      if (!m.has(k)) m.set(k, { key: k, per, chances: 0, hits: [] });
      const g = m.get(k);
      g.chances++;
      if (r.s) g.hits.push(r.s.start);
    }
  }
  for (const d of days) {
    for (const s of d.extra) {
      for (const g of m.values()) if (inGroup(g.key, s)) { g.hits.push(s.start); break; }
    }
  }
  for (const g of m.values()) {
    g.n = Math.min(optTarget(g.key), g.chances);
    g.hits.sort((a, b) => a - b);
  }
  return m;
}

// state: rest (niets gepland, niets gedaan), extra (niets gepland maar wel getraind), done, part (deels),
// missed (voorbij en niets gedaan), pre (voorbij, maar van vóór de routine), today (vandaag, nog te doen), todo (later),
// opt (alleen nog een optionele training open)
// items: [{ it, i (plek in planFor), s (sessie of null), opt, g (groep, bij optioneel en nog open) }]
// skipped: optionele trainingen die vervallen zijn: why 'done' (doel al gehaald) of 'past' (dag voorbij)
export function dayInfo(ts) {
  const day = startOfDay(ts);
  const today = startOfDay(Date.now());
  const me = matchDay(day);
  let items = me.res;
  const skipped = [];
  if (items.some((r) => r.opt && !r.s)) {
    const P = periodOf(day);
    const all = Array.from({ length: P.len }, (_, i) => {
      const x = startOfDay(addDays(P.ps, i));
      return x === day ? me : matchDay(x);
    });
    if (!all.includes(me)) all.push(me);
    const groups = optGroups(all, P.per);
    items = [];
    me.res.forEach((r) => {
      if (!r.opt || r.s) { items.push(r); return; }
      const g = groups.get(optKey(r.it));
      if (g.hits.length >= g.n) skipped.push({ ...r, g, why: 'done' });
      else if (day < today) skipped.push({ ...r, g, why: 'past' });
      else items.push({ ...r, g });
    });
  }
  const n = items.filter((r) => r.s).length;
  const need = items.filter((r) => !r.opt || r.s).length; // een open optionele training hoeft niet
  let state;
  if (!items.length) state = me.done.length ? 'extra' : 'rest';
  else if (!need) state = 'opt';
  else if (n === need) state = 'done';
  else if (n) state = 'part';
  else state = day < today ? (me.pre ? 'pre' : 'missed') : day === today ? 'today' : 'todo';
  return { ts: day, key: dayKey(day), items, skipped, extra: me.extra, done: me.done, custom: me.custom, pre: me.pre, state, isToday: day === today, past: day < today, future: day > today };
}

// ---------- Cardio ----------
export const cardioDur = (s) => (s && s.end && s.start ? Math.max(0, s.end - s.start) : 0);
const mmss = (sec) => {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};
export const fmtClock = (ms) => mmss((ms || 0) / 1000);
// Tempo: hardlopen min/km, fietsen km/u, zwemmen per 100 m
export function paceParts(sport, dist, dur) {
  if (!dist || !dur || dist <= 0 || dur <= 0) return null;
  const sec = dur / 1000;
  if (sport === 'bike') return { v: fmtNum(Math.round((dist / 1000 / (sec / 3600)) * 10) / 10), u: t('kmh') };
  if (sport === 'swim') return { v: mmss(sec / (dist / 100)), u: '/100 m' };
  return { v: mmss(sec / (dist / 1000)), u: '/km' };
}
export function paceText(sport, dist, dur) {
  const p = paceParts(sport, dist, dur);
  return p ? `${p.v} ${p.u}` : '';
}
export const paceLabel = (sport) => (sport === 'bike' ? t('cdSpeed') : t('cdPace'));
// Afstand in meters → tekst
export function distText(sport, m) {
  if (!m) return '—';
  if (sport === 'swim' && m < 10000) return `${fmtBig(m)} m`;
  return `${fmtNum(Math.round(m / 10) / 100)} km`;
}

export const cardioSports = () => SPORTS.filter((sp) => S.sessions.some((s) => isCardio(s) && !s.imported && sportOf(s) === sp));

// Kilometers per week (oud → nieuw) voor één sport
export function cardioWeeks(nWeeks, sport) {
  const out = [];
  let w = weekStart(Date.now());
  for (let i = 0; i < nWeeks; i++) { out.unshift({ ws: w, km: 0, n: 0, dur: 0 }); w = weekStart(addDays(w, -3)); }
  const idx = new Map(out.map((o, i) => [o.ws, i]));
  for (const s of S.sessions) {
    if (!isCardio(s) || s.imported || (sport && sportOf(s) !== sport)) continue;
    const i = idx.get(weekStart(s.start));
    if (i == null) continue;
    out[i].km += (s.dist || 0) / 1000;
    out[i].n++;
    out[i].dur += cardioDur(s);
  }
  out.forEach((o) => { o.km = Math.round(o.km * 100) / 100; });
  return out;
}
