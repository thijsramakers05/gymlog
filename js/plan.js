// Planning en cardio.
// Routine = vast weekschema (ma–zo) of een cyclus (bijv. Push–Pull–Legs–Rust die steeds herhaalt).
// Eén routine is actief. Losse dagen kun je aanpassen zonder de routine te veranderen (S.planDays).
// Plan-item: { t: 'tpl', id } (een workout) of { t: 'cardio', sport, label? }. opt: true = "of rust";
// or: true = keuze (alle or-items van een dag samen: één ervan doen). Lege dag = rust.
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
// Eenmalige week (1.24.0): routine met mode 'once' en week = maandag ('jjjj-mm-dd'). Geldt alleen die week,
// vóór de vaste routine (losse dagaanpassingen gaan er nog steeds voor). Staat nooit "aan" als vaste routine.
export const isOnce = (r) => !!r && r.mode === 'once';
export const activeRoutine = () => S.routines.find((r) => r.on && !isOnce(r)) || null;
export const routineById = (id) => S.routines.find((r) => r.id === id);
const tplOf = (id) => S.templates.find((x) => x.id === id);
const onceEnd = (r) => dayKey(addDays(keyTs(r.week), 6));
export const onceOf = (week) => S.routines.find((r) => isOnce(r) && r.week === week) || null;
export function onceFor(ts) {
  const k = dayKey(ts);
  return S.routines.find((r) => isOnce(r) && r.week && r.week <= k && k <= onceEnd(r)) || null;
}
// De routine die op een dag geldt: een eenmalige week, anders de vaste routine
export const routineOn = (ts) => onceFor(ts) || activeRoutine();

export function newRoutine(name) {
  const first = !S.routines.some((r) => !isOnce(r));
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
    if (isOnce(r)) { r.on = false; return; }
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
const beforeRoutine = (ts) => { const r = routineOn(ts); return !!(r && r.from && startOfDay(ts) < keyTs(r.from)); };

const valid = (items) => (items || []).filter((it) => (it.t === 'tpl' ? !!tplOf(it.id) : it.t === 'cardio'));
const norm = (it) => {
  const o = it.t === 'tpl' ? { t: 'tpl', id: it.id } : { t: 'cardio', sport: SPORTS.includes(it.sport) ? it.sport : 'run', ...(it.label ? { label: it.label } : {}) };
  if (it.opt) o.opt = true;
  if (it.or) o.or = true;
  return o;
};
const same = (a, b) => JSON.stringify(a.map(norm)) === JSON.stringify(b.map(norm));

// Plan voor een dag: eigen aanpassing, anders een eenmalige week, anders de actieve routine
export function planFor(ts) {
  const o = S.planDays[dayKey(ts)];
  if (o) return { items: valid(o.items), custom: true, pre: false };
  return { items: valid(routineItems(ts, routineOn(ts))), custom: false, pre: beforeRoutine(ts) };
}

// Eén dag aanpassen. Gelijk aan de routine = de aanpassing weer weghalen.
export function setDay(ts, items) {
  const k = dayKey(ts);
  if (same(items, valid(routineItems(ts, routineOn(ts))))) delete S.planDays[k];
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
export const hasPlanning = () => !!activeRoutine() || Object.keys(S.planDays).some((k) => S.planDays[k].items.length)
  || S.routines.some((r) => isOnce(r) && r.week && onceEnd(r) >= dayKey(Date.now()));

// Eenmalige week maken voor de week die begint op ws (maandag). Hij begint met wat er die week al gepland
// stond (vaste routine plus losse aanpassingen); die losse aanpassingen zitten er dan in en gaan weg.
// from: dagen vóór vandaag tellen niet als gemist.
export function newOnce(ws, name, days = null) {
  const week = dayKey(weekStart(ws));
  if (onceOf(week)) return null;
  const w0 = keyTs(week);
  const keys = Array.from({ length: 7 }, (_, i) => dayKey(addDays(w0, i)));
  const r = {
    id: uid(), name, mode: 'once', week, on: false,
    days: days ? JSON.parse(JSON.stringify(days)) : keys.map((k) => planFor(keyTs(k)).items.map(norm)),
    from: dayKey(Math.max(w0, startOfDay(Date.now()))),
  };
  if (!days) keys.forEach((k) => { delete S.planDays[k]; });
  S.routines.push(r);
  persist('routines', 'planDays');
  return r;
}
// Eenmalige week naar een andere week verplaatsen (geeft false als die week al een eenmalige planning heeft)
export function moveOnce(r, ws) {
  const week = dayKey(weekStart(ws));
  if (week === r.week) return true;
  if (onceOf(week)) return false;
  r.week = week;
  r.from = dayKey(Math.max(keyTs(week), startOfDay(Date.now())));
  persist('routines');
  return true;
}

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

// ---------- Onderdelen van een dag ----------
// Elk vast item is een los onderdeel. Alle items met or: true samen vormen één keuze
// ("Chest of Back of Hardlopen": één ervan doen is genoeg). Een keuze met één optie is gewoon een los onderdeel.
// Onderdeel: { choice, it, i (plek in planFor), opts: [{ it, i }] (bij een keuze), opt (rust mag ook), key }
export const optKey = (it) => (it.t === 'tpl' ? 'tpl:' + it.id : 'cardio:' + it.sport);
const choiceKey = (opts) => 'or:' + [...new Set(opts.map((o) => optKey(o.it)))].sort().join('|');
export function dayUnits(items) {
  const list = items.map((it, i) => ({ it, i }));
  const ors = list.filter((x) => x.it.or);
  const units = [];
  let placed = false;
  for (const x of list) {
    if (x.it.or && ors.length > 1) {
      if (placed) continue;
      placed = true;
      units.push({ choice: true, it: ors[0].it, i: ors[0].i, opts: ors, opt: ors.some((o) => o.it.opt), key: choiceKey(ors) });
    } else units.push({ choice: false, it: x.it, i: x.i, opt: !!x.it.opt, key: optKey(x.it) });
  }
  return units;
}
// Tekst van een onderdeel: "Push", "Wielrennen of rust", "Chest of Back of Hardlopen"
export function unitText(u) {
  const names = u.choice ? u.opts.map((o) => itemName(o.it)) : [itemName(u.it)];
  if (u.opt) names.push(t('rest').toLowerCase());
  return names.join(` ${t('planOr')} `);
}
// Naam van een optionele groep: bij cardio de sport (alle ritten tellen mee, ook met een ander doel)
const groupItemName = (it) => (it.t === 'tpl' ? itemName(it) : sportName(it.sport));
export const groupText = (u) => (u.choice ? u.opts.map((o) => groupItemName(o.it)).join(` ${t('planOr')} `) : groupItemName(u.it));
export const unitIcon = (u) => (u.choice ? 'split' : itemIcon(u.it));
// Hele dag als tekst
export const planText = (items, sep = ', ') => dayUnits(items).map(unitText).join(sep);

// ---------- Optioneel ("Wielrennen of rust") ----------
// Hetzelfde optionele onderdeel op meerdere dagen is samen één doel per week (bij een cyclus: per ronde),
// bijv. "Wielrennen 1× per week, op ma, do of za". Is het doel gehaald, dan worden de andere optionele
// dagen vanzelf rust. Een optionele dag telt nooit als gemist. Aantal per groep in routine.optN[key].
const inKey = (k, s) => (k.startsWith('tpl:') ? !isCardio(s) && s.templateId === k.slice(4) : isCardio(s) && 'cardio:' + sportOf(s) === k);
const inGroup = (key, s) => (key.startsWith('or:') ? key.slice(3).split('|').some((k) => inKey(k, s)) : inKey(key, s));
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
// Optionele groepen in een routine: [{ key, u (onderdeel), it, days: [dagindex…], n }]
export function routineOptGroups(r) {
  const m = new Map();
  r.days.forEach((items, i) => dayUnits(valid(items)).forEach((u) => {
    if (!u.opt) return;
    if (!m.has(u.key)) m.set(u.key, { key: u.key, u, it: u.it, days: [] });
    const g = m.get(u.key);
    if (!g.days.includes(i)) g.days.push(i);
  }));
  return [...m.values()].map((g) => ({ ...g, n: Math.min(optTarget(g.key, r), g.days.length) }));
}
// De periode waarin een optioneel doel geldt: de week (ma–zo), of de cyclusronde. In een eenmalige week
// geldt die week, met de doelen van die eenmalige planning.
function periodOf(ts) {
  const once = onceFor(ts);
  if (once) return { ps: keyTs(once.week), len: 7, per: 'week', r: once };
  const r = activeRoutine();
  if (r && r.mode === 'cycle' && r.days.length) {
    const i = routineIndex(r, ts);
    return { ps: startOfDay(addDays(startOfDay(ts), -i)), len: r.days.length, per: 'cycle', r };
  }
  return { ps: startOfDay(weekStart(ts)), len: 7, per: 'week', r };
}

// Plan en trainingen van één dag aan elkaar koppelen. Eerst precies (dezelfde workout of sport),
// pas daarna "een andere krachttraining"; vaste onderdelen gaan voor optionele.
// Bij een keuze telt elke optie; it/i worden dan de optie die je deed.
function matchDay(day) {
  const { items, custom, pre } = planFor(day);
  const done = sessionsOn(day);
  const used = new Set();
  const res = dayUnits(items).map((u) => ({ ...u, s: null, ...(u.choice ? { left: u.opts, gone: [] } : {}) }));
  const pass = (list, fn) => list.forEach((r) => {
    if (r.s) return;
    const cands = r.choice ? r.opts : [{ it: r.it, i: r.i }];
    for (const s of done) {
      if (used.has(s.id)) continue;
      const o = cands.find((c) => fn(c.it, s));
      if (!o) continue;
      r.s = s;
      r.it = o.it;
      r.i = o.i;
      used.add(s.id);
      return;
    }
  });
  const fixed = res.filter((r) => !r.opt);
  const opts = res.filter((r) => r.opt);
  pass(fixed, exact); pass(opts, exact); pass(fixed, loose); pass(opts, loose);
  return { day, res, done, extra: done.filter((x) => !used.has(x.id)), custom, pre };
}

// Per optionele groep in een periode: kansen (optionele dagen), wanneer gedaan (hits) en het doel (n).
// Een training op een dag waar hij niet gepland stond telt ook mee.
function optGroups(days, per, rt) {
  const m = new Map();
  for (const d of days) {
    for (const r of d.res) {
      if (!r.opt) continue;
      if (!m.has(r.key)) m.set(r.key, { key: r.key, per, chances: 0, hits: [] });
      const g = m.get(r.key);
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
    g.n = Math.min(optTarget(g.key, rt), g.chances);
    g.hits.sort((a, b) => a - b);
  }
  return m;
}

// state: rest (niets gepland, niets gedaan), extra (niets gepland maar wel getraind), done, part (deels),
// missed (voorbij en niets gedaan), pre (voorbij, maar van vóór de routine), today (vandaag, nog te doen), todo (later),
// opt (alleen nog een optioneel onderdeel open)
// items: onderdelen (zie dayUnits) met s (sessie of null), g (groep, bij optioneel en nog open) en bij een keuze
//   left (opties die nog over zijn) en gone (opties die je deze week/ronde op een andere dag al deed, met when)
// skipped: optionele onderdelen die vervallen zijn: why 'done' (doel al gehaald) of 'past' (dag voorbij)
export function dayInfo(ts) {
  const day = startOfDay(ts);
  const today = startOfDay(Date.now());
  const me = matchDay(day);
  let period = null;
  const getPeriod = () => {
    if (period) return period;
    const P = periodOf(day);
    const all = Array.from({ length: P.len }, (_, i) => {
      const x = startOfDay(addDays(P.ps, i));
      return x === day ? me : matchDay(x);
    });
    if (!all.includes(me)) all.push(me);
    period = { all, groups: optGroups(all, P.per, P.r) };
    return period;
  };
  const items = [];
  const skipped = [];
  for (const r of me.res) {
    if (!r.s && r.opt) {
      const g = getPeriod().groups.get(r.key);
      if (g.hits.length >= g.n) { skipped.push({ ...r, g, why: 'done' }); continue; }
      if (day < today) { skipped.push({ ...r, g, why: 'past' }); continue; }
      r.g = g;
    }
    // Keuze: wat je deze week (of ronde) op een andere dag al deed, valt weg, zolang er nog iets overblijft
    if (!r.s && r.choice && day >= today) {
      const others = getPeriod().all.filter((x) => x !== me).flatMap((x) => x.done);
      const gone = [];
      const left = r.opts.filter((o) => {
        const s = others.find((x) => exact(o.it, x));
        if (s) gone.push({ ...o, when: s.start });
        return !s;
      });
      if (left.length && gone.length) { r.left = left; r.gone = gone; }
    }
    items.push(r);
  }
  const n = items.filter((r) => r.s).length;
  const need = items.filter((r) => !r.opt || r.s).length; // een open optioneel onderdeel hoeft niet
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
