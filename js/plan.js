// Planning en cardio.
// Routine = vast weekschema (ma–zo) of een cyclus (bijv. Push–Pull–Legs–Rust die steeds herhaalt).
// Eén routine is actief. Losse dagen kun je aanpassen zonder de routine te veranderen (S.planDays).
// Plan-item: { t: 'tpl', id } (een workout) of { t: 'cardio', sport, label? }. Lege dag = rust.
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
const norm = (it) => (it.t === 'tpl' ? { t: 'tpl', id: it.id } : { t: 'cardio', sport: SPORTS.includes(it.sport) ? it.sport : 'run', ...(it.label ? { label: it.label } : {}) });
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

// state: rest (niets gepland, niets gedaan), extra (niets gepland maar wel getraind), done, part (deels),
// missed (voorbij en niets gedaan), pre (voorbij, maar van vóór de routine), today (vandaag, nog te doen), todo (later)
export function dayInfo(ts) {
  const day = startOfDay(ts);
  const today = startOfDay(Date.now());
  const { items, custom, pre } = planFor(day);
  const done = sessionsOn(day);
  const used = new Set();
  const res = items.map((it) => ({ it, s: null }));
  res.forEach((r) => {
    const s = done.find((x) => !used.has(x.id) && exact(r.it, x));
    if (s) { r.s = s; used.add(s.id); }
  });
  // Een andere krachttraining telt ook voor een geplande workout (bijv. een lege workout gestart)
  res.forEach((r) => {
    if (r.s || r.it.t !== 'tpl') return;
    const s = done.find((x) => !used.has(x.id) && !isCardio(x));
    if (s) { r.s = s; used.add(s.id); }
  });
  const extra = done.filter((x) => !used.has(x.id));
  const n = res.filter((r) => r.s).length;
  let state;
  if (!res.length) state = done.length ? 'extra' : 'rest';
  else if (n === res.length) state = 'done';
  else if (n) state = 'part';
  else state = day < today ? (pre ? 'pre' : 'missed') : day === today ? 'today' : 'todo';
  return { ts: day, key: dayKey(day), items: res, extra, done, custom, pre, state, isToday: day === today, past: day < today, future: day > today };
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
