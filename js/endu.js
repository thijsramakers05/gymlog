// Duursport (1.19.0): trainingsschema's voor hardlopen, fietsen en zwemmen (triathlon), naast de sportschool.
// Schema: { id, title, subtitle, start, end, restDays, zones: { run|bike|swim: { min, max, alarm } }, garminZones,
//   defaults: { runPaceSec, bikeKmh, swimPaceSec }, phases: [{ name, weeks: [a, b], focus }],
//   weeks: [{ n, start, end, note, sessions: [training] }], guidance: { run, bike, swim, rules, avoid },
//   test: { description, weeks, goal, goalSec } | null, targetCols, targets, createdAt, source }
// Training: { id, sport: run|bike|swim|strength|other, label, minutes, maxMinutes, dist (m), title, steps, test, day (1 = ma … 7 = zo) }
// Gedaan = een gewone cardiosessie met ep: '<schema>|<training>' (dus ook in historie, bij vrienden en in de statistieken).
// Overgeslagen, of kracht/overig gedaan: S.endMarks['<schema>|<training>'] = { st: 'skip'|'done', date: 'jjjj-mm-dd' }.
// Instellingen (gesynct): S.endu = { on, active, runPaceSec, bikeKmh, swimPaceSec, routes: [{ id, name, km, sport: run|bike|both, line? }] }.
// line = de lijn van een route uit Garmin (1.33.0, zie routes.js); rouOff = geheime verschuiving bij het weglaten van begin en eind.
// Welke modus (Gym of Duur) je ziet, onthoudt elk toestel zelf (localStorage).
import { S, persist } from './store.js';
import { uid, DAY, startOfDay, addDays } from './util.js';
import { t } from './i18n.js';
import { isCardio, sportOf, dayKey, keyTs, cardioDur } from './plan.js';

export const ESPORTS = ['run', 'bike', 'swim', 'strength', 'other'];
export const isCardioSport = (sp) => sp === 'run' || sp === 'bike' || sp === 'swim';
export const enSport = (s) => (ESPORTS.includes(s && s.sport) ? s.sport : 'other');
export const enSportName = (s) => {
  const sp = enSport(s);
  if (sp === 'other' || (sp === 'strength' && s.label)) return s.label || t('enOther');
  return t('enSport_' + sp);
};
export const enSportIcon = (sp) => (isCardioSport(sp) ? sp : sp === 'strength' ? 'dumbbell' : 'star');

// ---------- Modus en instellingen ----------
const MODE_KEY = 'gymbie-mode';
export const enduOn = () => !!(S.endu && S.endu.on);
export function enduMode() {
  if (!enduOn()) return false;
  try { return localStorage.getItem(MODE_KEY) === 'endu'; } catch (e) { return false; }
}
export function setEnduMode(on) {
  try { localStorage.setItem(MODE_KEY, on ? 'endu' : 'gym'); } catch (e) { /* privémodus */ }
}
export function enduSet(patch) {
  S.endu = { ...(S.endu || {}), ...patch };
  return persist('endu');
}
const num = (v) => { const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v; return Number.isFinite(n) ? n : null; };
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const isISO = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
export { isISO };

// ---------- Schema's ----------
export const plans = () => S.endPlans || [];
export const planById = (id) => plans().find((p) => p.id === id) || null;
export function activePlan() {
  const p = planById(S.endu && S.endu.active);
  if (p) return p;
  return [...plans()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null;
}
export function sessionsOf(plan) {
  const out = [];
  ((plan && plan.weeks) || []).forEach((w) => (w.sessions || []).forEach((s) => out.push({ ...s, week: w })));
  return out;
}
export const findSess = (plan, sid) => sessionsOf(plan).find((s) => s.id === sid) || null;
export const epKey = (pid, sid) => pid + '|' + sid;
const splitKey = (k) => { const i = String(k).indexOf('|'); return i < 0 ? [k, ''] : [k.slice(0, i), k.slice(i + 1)]; };
export function epOf(s) {
  if (!s || !s.ep) return null;
  const [pid, sid] = splitKey(s.ep);
  const plan = planById(pid);
  const sess = plan && findSess(plan, sid);
  return sess ? { plan, sess } : null;
}

// Wat er met elke training gebeurd is: sid → { st: 'done'|'skip', date, s (cardiosessie, als die er is) }
export function logIndex(pid) {
  const m = new Map();
  for (const [k, v] of Object.entries(S.endMarks || {})) {
    const [p, sid] = splitKey(k);
    if (p === pid && v && (v.st === 'skip' || v.st === 'done')) m.set(sid, { st: v.st, date: v.date });
  }
  for (const s of S.sessions) {
    if (!isCardio(s) || !s.ep) continue;
    const [p, sid] = splitKey(s.ep);
    if (p === pid) m.set(sid, { st: 'done', date: dayKey(s.end || s.start), s });
  }
  return m;
}
export async function setMark(pid, sid, mark) {
  S.endMarks = { ...(S.endMarks || {}) };
  if (mark) S.endMarks[epKey(pid, sid)] = mark; else delete S.endMarks[epKey(pid, sid)];
  await persist('endMarks');
}

export const todayKey = () => dayKey(Date.now());
export function calendarWeek(plan) {
  const tk = todayKey();
  return ((plan && plan.weeks) || []).find((w) => isISO(w.start) && isISO(w.end) && w.start <= tk && tk <= w.end) || null;
}
export function phaseIdx(plan, n) {
  return ((plan && plan.phases) || []).findIndex((p) => Array.isArray(p.weeks) && n >= p.weeks[0] && n <= p.weeks[1]);
}
// Datum van een training met een vaste dag (1 = maandag)
export function sessDate(s) {
  if (!s.day || !s.week || !isISO(s.week.start)) return null;
  const st = keyTs(s.week.start);
  for (let i = 0; i < 7; i++) {
    const d = addDays(st, i);
    if (((new Date(d).getDay() + 6) % 7) + 1 === s.day) return d;
  }
  return null;
}
// Volgende training: optionele trainingen (1.24.0) slaan we over, die doe je als je zin en tijd hebt
export const nextOpen = (plan, idx) => sessionsOf(plan).find((s) => !idx.has(s.id) && !s.opt) || null;
// Tellen: vaste trainingen (gedaan / totaal) en optionele die je gedaan hebt
export function planCount(plan, idx) {
  const all = sessionsOf(plan);
  const fixed = all.filter((s) => !s.opt);
  return {
    done: fixed.filter((s) => idx.has(s.id)).length, total: fixed.length,
    optDone: all.filter((s) => s.opt && idx.has(s.id) && idx.get(s.id).st === 'done').length,
    optTotal: all.length - fixed.length,
  };
}
export const minsTxt = (s) => (s.minutes ? (s.maxMinutes && s.maxMinutes > s.minutes ? `${s.minutes}–${s.maxMinutes}` : `${s.minutes}`) : '–');
// Doel-tekst op een Garmin-sessie die aan een training hangt ("Week 3 · 60 min")
export const epGoal = (s) => `${t('enWeekN', { n: s.week.n })} · ${minsTxt(s)} min`;

// Gedane trainingen (nieuwste eerst), met de bijbehorende cardiosessie
export function doneList(plan, idx) {
  return sessionsOf(plan).map((s) => ({ s, l: idx.get(s.id) })).filter((x) => x.l)
    .sort((a, b) => String(b.l.date).localeCompare(String(a.l.date)));
}

// ---------- Tempo in je zone ----------
const daysSince = (ts) => Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY);
const recent = (sp) => S.sessions.filter((s) => isCardio(s) && !s.imported && sportOf(s) === sp && s.dist > 0 && cardioDur(s) > 0);
const inZone = (s, z, slack) => !z || (s.hr && s.hr >= z.min - slack && s.hr <= (z.alarm || z.max) + slack);

// { v: getal, src: tekst } — v = sec per km (lopen), km/u (fietsen) of sec per 100 m (zwemmen)
export function zonePace(sp, plan) {
  const set = S.endu || {};
  const def = (plan && plan.defaults) || {};
  const z = plan && plan.zones && plan.zones[sp];
  const own = num(sp === 'run' ? set.runPaceSec : sp === 'bike' ? set.bikeKmh : set.swimPaceSec);
  if (own) return { v: own, src: t('enPaceSet') };
  const list = recent(sp);
  if (sp === 'run') {
    const test = list.find((s) => num(s.testPace));
    if (test && daysSince(test.end) <= 35) return { v: test.testPace, src: t('enPaceTest', { date: shortDate(test.end) }) };
  }
  const q = list.filter((s) => inZone(s, z, sp === 'bike' ? 5 : 2)).slice(0, 3);
  if (q.length) {
    const per = (s) => {
      const sec = cardioDur(s) / 1000;
      return sp === 'bike' ? (s.dist / 1000) / (sec / 3600) : sp === 'swim' ? sec / (s.dist / 100) : sec / (s.dist / 1000);
    };
    const v = q.reduce((a, s) => a + per(s), 0) / q.length;
    return { v, src: t(z ? 'enPaceZone_' + sp : 'enPaceLast_' + sp, { n: q.length }) };
  }
  const d = num(sp === 'run' ? def.runPaceSec : sp === 'bike' ? def.bikeKmh : def.swimPaceSec);
  if (d) return { v: d, src: t('enPaceStart') };
  return { v: sp === 'run' ? 400 : sp === 'bike' ? 25 : 150, src: t('enPaceDefault') };
}
export const shortDate = (ts) => new Date(ts).toLocaleDateString(S.settings.lang === 'en' ? 'en-GB' : 'nl-NL', { day: 'numeric', month: 'short' });
export const fmtPace = (sec) => { const s = Math.round(sec); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export function parsePace(v) {
  const m = String(v || '').trim().match(/^(\d{1,2})[:.,'](\d{2})$/);
  return m ? +m[1] * 60 + +m[2] : null;
}
export const fmtKm = (km) => (Math.round(km * 10) / 10).toLocaleString(S.settings.lang === 'en' ? 'en-GB' : 'nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export function paceShow(sp, v) {
  if (sp === 'bike') return { v: fmtKm(v), u: t('kmh') };
  if (sp === 'swim') return { v: fmtPace(v), u: '/100 m' };
  return { v: fmtPace(v), u: '/km' };
}

// Verwachte afstand voor de geplande tijd. Lopen/fietsen in km, zwemmen in meters.
export function distanceInfo(sess, plan) {
  const sp = enSport(sess);
  if (!isCardioSport(sp) || !sess.minutes) return null;
  const lo = sess.minutes;
  const hi = Math.max(sess.maxMinutes || lo, lo);
  const p = zonePace(sp, plan);
  let at;
  if (sp === 'run') at = (m) => (m * 60) / p.v;
  else if (sp === 'bike') at = (m) => (m / 60) * p.v;
  else at = (m) => ((m * 60) / p.v) * 100;
  const minutesFor = sp === 'run' ? (km) => (km * p.v) / 60 : sp === 'bike' ? (km) => (km / p.v) * 60 : (m) => ((m / 100) * p.v) / 60;
  return { sp, lo: at(lo), hi: at(hi), mid: at((lo + hi) / 2), pace: p, minutesFor };
}

// ---------- Feedback op een gedane training ----------
export function feedback(l, sess, plan) {
  if (!l) return [];
  if (l.st === 'skip') return [{ k: 'muted', t: t('enFbSkipped') }];
  const s = l.s;
  if (!s) return [{ k: 'good', t: t('enFbDone') }];
  const out = [];
  const sp = enSport(sess);
  const z = plan.zones && plan.zones[sp];
  const mins = cardioDur(s) / 60000;
  if (sess.minutes && mins) {
    const lo = sess.minutes;
    const hi = Math.max(sess.maxMinutes || lo, lo);
    if (mins < lo - 4) out.push({ k: 'warn', t: t('enFbShort', { n: Math.round(lo - mins) }) });
    else if (mins > hi + 10) out.push({ k: 'warn', t: t('enFbLong', { n: Math.round(mins - hi) }) });
    else out.push({ k: 'good', t: t('enFbDurOk') });
  }
  if (z && s.hr) {
    const cap = z.alarm || z.max;
    if (s.hr > cap) out.push({ k: 'bad', t: t('enFbHrHigh', { hr: s.hr, cap }) });
    else if (s.hr > z.max) out.push({ k: 'warn', t: t('enFbHrAbove', { hr: s.hr }) });
    else if (s.hr >= z.min - 3) out.push({ k: 'good', t: t('enFbHrIn', { hr: s.hr }) });
    else out.push({ k: 'info', t: t('enFbHrBelow', { hr: s.hr }) });
  }
  if (z && s.hrMax && s.hrMax >= (z.alarm || z.max) + 10) out.push({ k: 'warn', t: t('enFbPeak', { hr: s.hrMax }) });
  if (sess.test && num(s.testPace) && plan.test && Array.isArray(plan.test.goalSec)) {
    out.push(s.testPace <= plan.test.goalSec[1]
      ? { k: 'good', t: t('enFbTestGoal', { pace: fmtPace(s.testPace) }) }
      : { k: 'info', t: t('enFbTest', { pace: fmtPace(s.testPace) }) });
  }
  return out;
}

// Cardiosessies van dezelfde sport in die week die bij deze training kunnen horen (1.22.0): nog los, of nu gekoppeld
// aan een andere training van hetzelfde schema (dan verplaats je hem). Geeft [{ s, other }]; other = { plan, sess }
// waar hij nu bij hoort, of null. Losse eerst, dan op datum.
export function linkCandidates(sess, plan) {
  const sp = enSport(sess);
  if (!isCardioSport(sp)) return [];
  const w = sess.week;
  const from = isISO(w.start) ? keyTs(w.start) : addDays(startOfDay(Date.now()), -7);
  const to = isISO(w.end) ? addDays(keyTs(w.end), 1) : Date.now() + DAY;
  const key = plan ? epKey(plan.id, sess.id) : null;
  const out = [];
  for (const s of S.sessions) {
    if (!isCardio(s) || s.imported || sportOf(s) !== sp || s.start < from || s.start >= to) continue;
    if (s.ep && s.ep === key) continue;
    const other = s.ep ? epOf(s) : null; // null bij een verdwenen schema: telt als los
    if (other && (!plan || other.plan.id !== plan.id)) continue; // hoort bij een ander schema: laten staan
    out.push({ s, other });
  }
  return out.sort((a, b) => (a.other ? 1 : 0) - (b.other ? 1 : 0) || a.s.start - b.s.start).slice(0, 6);
}

// Hoe goed een open training past bij een sessie op tijdstip ts van mins minuten (lager = beter).
// Zelfde dag (als het schema vaste dagen heeft) en lang genoeg wint; anders telt elke dag ernaast als 10 minuten verschil.
function matchScore(s, ts, mins) {
  const d = sessDate(s);
  const dayDiff = d ? Math.abs(Math.round((startOfDay(ts) - startOfDay(d)) / DAY)) : null;
  const lo = s.minutes || 0;
  const hi = Math.max(s.maxMinutes || lo, lo);
  const durDiff = mins && lo ? (mins < lo ? lo - mins : mins > hi ? mins - hi : 0) : 0;
  const opt = s.opt ? 20 : 0; // optioneel: liever een vaste training van die week
  if (dayDiff === 0 && (!mins || !lo || mins >= lo * 0.5)) return -1e6 + durDiff + opt;
  return durDiff + opt + (dayDiff == null ? 15 : dayDiff * 10);
}

// De open training van deze sport in die week die het best past (voor Garmin en "Hoort dit bij je schema?").
// Tot 1.22.0 was dat gewoon de eerste open training van de week, ook als je een andere bedoelde.
export function openMatch(sport, ts, mins = null) {
  if (!enduOn()) return null;
  const plan = activePlan();
  if (!plan) return null;
  const idx = logIndex(plan.id);
  const k = dayKey(ts);
  const open = sessionsOf(plan).filter((s) => !idx.has(s.id) && enSport(s) === sport
    && isISO(s.week.start) && s.week.start <= k && k <= s.week.end);
  if (!open.length) return null;
  const best = open.map((s, i) => ({ s, i, sc: matchScore(s, ts, mins) })).sort((a, b) => a.sc - b.sc || a.i - b.i)[0];
  return { plan, sess: best.s };
}

// ---------- Inlezen ----------
const safeId = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);

export function normalizePlan(p, startOverride) {
  if (!p || typeof p !== 'object' || !Array.isArray(p.weeks) || !p.weeks.length) throw new Error('noweeks');
  const zone = (z) => (z && num(z.min) && num(z.max) ? { min: num(z.min), max: num(z.max), alarm: num(z.alarm) } : null);
  const start0 = isISO(startOverride) ? startOverride : isISO(p.start) ? p.start : null;
  const used = new Set();
  const weeks = p.weeks.map((w, wi) => {
    const n = num(w && w.n) || wi + 1;
    let ws = isISO(w && w.start) && !startOverride ? w.start : null;
    let we = isISO(w && w.end) && !startOverride ? w.end : null;
    if (!ws && start0) { ws = dayKey(addDays(keyTs(start0), (n - 1) * 7)); we = dayKey(addDays(keyTs(ws), 6)); }
    if (ws && !we) we = dayKey(addDays(keyTs(ws), 6));
    return {
      n, start: ws, end: we, note: str(w && w.note),
      sessions: (Array.isArray(w && w.sessions) ? w.sessions : []).map((s, si) => {
        const sport = ESPORTS.includes(s && s.sport) ? s.sport : 'other';
        let id = safeId(s && s.id) || `w${n}-${si}-${sport}`;
        while (used.has(id)) id += 'x';
        used.add(id);
        const day = num(s && s.day);
        return {
          id, sport, label: sport === 'other' || sport === 'strength' ? str(s && s.label) : '',
          minutes: num(s && s.minutes), maxMinutes: num(s && s.maxMinutes), dist: num(s && s.dist), title: str(s && s.title),
          steps: (Array.isArray(s && s.steps) ? s.steps : []).filter((x) => num(x && x.minutes) > 0)
            .map((x) => ({ minutes: num(x.minutes), label: str(x.label), kind: x.kind === 'easy' ? 'easy' : 'main' })),
          test: s && s.test ? str(s.test) : null,
          day: day >= 1 && day <= 7 ? Math.round(day) : null,
          ...(s && (s.opt === true || s.optional === true) ? { opt: true } : {}),
        };
      }),
    };
  });
  if (!weeks.some((w) => w.sessions.length)) throw new Error('noweeks');
  const strs = (a) => (Array.isArray(a) ? a : []).map(str).filter(Boolean).slice(0, 8);
  const g = p.guidance || {};
  const z = p.zones || {};
  const d = p.defaults || {};
  const te = p.test && typeof p.test === 'object' ? p.test : null;
  return {
    id: safeId(p.id) || 'plan-' + uid(),
    title: str(p.title) || t('enPlanDefault'), subtitle: str(p.subtitle),
    start: weeks[0].start || null, end: weeks[weeks.length - 1].end || null,
    restDays: num(p.restDays) && num(p.restDays) <= 4 ? Math.round(num(p.restDays)) : null,
    zones: { run: zone(z.run), bike: zone(z.bike), swim: zone(z.swim) },
    garminZones: (Array.isArray(p.garminZones) ? p.garminZones : []).filter((x) => num(x && x.zone) && num(x.min) && num(x.max)).map((x) => ({ zone: num(x.zone), min: num(x.min), max: num(x.max) })),
    defaults: { runPaceSec: num(d.runPaceSec), bikeKmh: num(d.bikeKmh), swimPaceSec: num(d.swimPaceSec) },
    phases: (Array.isArray(p.phases) ? p.phases : []).filter((x) => x && Array.isArray(x.weeks) && x.weeks.length === 2).map((x) => ({ name: str(x.name), weeks: [num(x.weeks[0]), num(x.weeks[1])], focus: str(x.focus) })),
    weeks,
    guidance: { run: strs(g.run), bike: strs(g.bike), swim: strs(g.swim), rules: strs(g.rules), avoid: strs(g.avoid) },
    test: te ? { description: str(te.description), weeks: (Array.isArray(te.weeks) ? te.weeks : []).map(num).filter(Boolean), goal: str(te.goal), goalSec: Array.isArray(te.goalSec) && te.goalSec.length === 2 && te.goalSec.every((x) => num(x)) ? te.goalSec.map(num) : null } : null,
    targetCols: strs(p.targetCols).slice(0, 3),
    targets: (Array.isArray(p.targets) ? p.targets : []).map((x) => ({ metric: str(x && x.metric), now: str(x && x.now), mid: str(x && x.mid), end: str(x && x.end) })).filter((x) => x.metric).slice(0, 10),
    createdAt: str(p.createdAt) || new Date().toISOString(),
    source: str(p.source),
  };
}

// Tekst (JSON van Claude, eventueel met ```json eromheen) → { plans: [ruw], logs: [] }
export function parseImport(text) {
  let s = String(text || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('nojson');
  let o;
  try { o = JSON.parse(s.slice(a, b + 1)); } catch (e) { throw new Error('nojson'); }
  if (o && o.gymbie === 'endu' && Array.isArray(o.plans)) return { plans: o.plans, logs: Array.isArray(o.logs) ? o.logs : [] };
  if (o && o.plan && typeof o.plan === 'object') return { plans: [o.plan], logs: Array.isArray(o.logs) ? o.logs : [] };
  if (o && Array.isArray(o.weeks)) return { plans: [o], logs: [] };
  throw new Error('noweeks');
}

// Gelogde trainingen uit een importbestand (bijv. het Zone 2 Logboek) omzetten naar cardiosessies en markeringen
export function importLogs(plan, logs) {
  const out = { sessions: [], marks: {} };
  const have = new Set(S.sessions.filter((s) => s.ep).map((s) => s.ep));
  const gids = new Set(S.sessions.filter((s) => s.garminId).map((s) => String(s.garminId)));
  for (const l of logs) {
    const sid = safeId(l && l.sid);
    const sess = sid && findSess(plan, sid);
    if (!sess || !isISO(l.date)) continue;
    const key = epKey(plan.id, sid);
    if (l.status === 'skipped') { out.marks[key] = { st: 'skip', date: l.date }; continue; }
    const sp = enSport(sess);
    if (!isCardioSport(sp)) { out.marks[key] = { st: 'done', date: l.date }; continue; }
    if (have.has(key) || (l.garminId && gids.has(String(l.garminId)))) continue;
    const mins = num(l.minutes);
    if (!mins) continue;
    const [y, m, d] = l.date.split('-').map(Number);
    const end = new Date(y, m - 1, d, 18, 0).getTime();
    const km = num(l.km);
    out.sessions.push({
      id: uid(), kind: 'cardio', sport: sp,
      name: sess.title && sess.title.length <= 40 ? sess.title : t('enSport_' + sp),
      gymId: null, templateId: null, start: end - Math.round(mins * 60000), end, items: [],
      dist: km ? Math.round(sp === 'swim' && km > 20 ? km : km * 1000) : null,
      hr: num(l.avgHr) ? Math.round(l.avgHr) : null, hrMax: num(l.maxHr) ? Math.round(l.maxHr) : null,
      kcal: num(l.kcal) ? Math.round(l.kcal) : null, feel: num(l.feel) >= 1 && num(l.feel) <= 5 ? Math.round(l.feel) : null,
      note: str(l.note), goal: `${t('enWeekN', { n: sess.week.n })} · ${minsTxt(sess)} min`,
      ep: key, testPace: num(l.testPaceSec) || null,
      ...(l.garminId ? { garminId: l.garminId, src: 'garmin' } : {}),
    });
  }
  return out;
}

// Opdracht om in een gesprek met Claude te plakken, samen met je schema
export function claudePrompt() {
  const nl = S.settings.lang !== 'en';
  const head = nl
    ? 'Zet het trainingsschema dat ik hieronder geef (of als bestand meestuur) om naar het Gymbie-schemaformaat. Antwoord met alleen één JSON-blok, zodat ik het in Gymbie kan plakken (Training › Duur › Importeren).'
    : 'Convert the training plan I give below (or attach as a file) into the Gymbie plan format. Reply with a single JSON block only, so I can paste it into Gymbie (Training › Endurance › Import).';
  return `${head}

Today is ${todayKey()}. Use exactly this JSON shape:
{"title": string, "subtitle": string, "start": "YYYY-MM-DD" or null, "restDays": number or null,
 "zones": {"run": {"min": n, "max": n, "alarm": n or null} or null, "bike": {...} or null, "swim": {...} or null},
 "garminZones": [{"zone": 1, "min": n, "max": n}],
 "defaults": {"runPaceSec": n or null, "bikeKmh": n or null, "swimPaceSec": n or null},
 "phases": [{"name": string, "weeks": [firstWeek, lastWeek], "focus": string}],
 "weeks": [{"n": 1, "start": "YYYY-MM-DD" or null, "note": string,
   "sessions": [{"sport": "run"|"bike"|"swim"|"strength"|"other", "label": string, "day": 1-7 or null,
     "minutes": n or null, "maxMinutes": n or null, "dist": metres or null, "title": string,
     "steps": [{"minutes": n, "label": string, "kind": "main"|"easy"}], "test": string or null, "opt": true or false}]}],
 "guidance": {"run": [string], "bike": [string], "swim": [string], "rules": [string], "avoid": [string]},
 "test": {"description": string, "weeks": [n], "goal": string, "goalSec": [fastSecPerKm, slowSecPerKm] or null} or null,
 "targetCols": [string, string, string], "targets": [{"metric": string, "now": string, "mid": string, "end": string}]}
Rules:
- Write all text in the plan's own language; keep each string under about 140 characters, at most 6 items per guidance list.
- One entry in "weeks" per week, in order, with every session of that week. "day" is the weekday (1 = Monday) if the plan fixes it, else null.
- A brick or combined session (e.g. bike then run) becomes separate sessions for each sport on the same day; say so in "title".
- "minutes" = planned duration (lower bound of a range), "maxMinutes" = upper bound or null. "dist" only if the plan gives a distance (metres).
- "label" only for "strength"/"other" (e.g. "Core", "Stretching"); otherwise "".
- "opt": true only for sessions the plan marks as optional or extra ("if you feel good", "optional brick run"); else false.
- "steps": the parts of a session if given (warm-up/cool-down "easy", the main block "main"); else one "main" step.
- "zones": heart-rate limits in bpm for easy/zone sessions per sport; "alarm" = hard upper limit if given.
- "start": the date of the first Monday if the plan has dates; else null (Gymbie then asks for a start date). "restDays": minimum days between sessions if the plan says so.
- "swimPaceSec" is seconds per 100 m; "runPaceSec" seconds per km.
- Use null or [] for anything the plan does not contain. Never invent sessions.`;
}
