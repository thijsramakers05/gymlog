// Duursport-schermen (1.19.0). Staan in de tab Training: met de schakelaar Gym | Duur bovenaan
// (alleen als Duursport aanstaat in Profiel). Vier onderdelen: Volgende, Schema, Voortgang, Routes.
import { S, persist, putSession } from '../store.js';
import { A, CH, render, go } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, uid, parseNum, fmtBig, startOfDay, addDays, weekStart, DAY } from '../util.js';
import { lineChart } from '../charts.js';
import { dayKey, keyTs, cardioDur } from '../plan.js';
import * as E from '../endu.js';
import { actionSheet, choose, confirmDialog, openSheet, updateSheet, closeSheet, sheetEl, toast } from '../ui.js';
import { connected as garminConnected } from '../garmin.js';
import { recoveryCard, garminNotice, runSync } from './garmin.js';
import { routeSvg } from '../routes.js';

const TABS = ['next', 'schema', 'progress', 'routes'];
let sub = (() => { try { const v = localStorage.getItem('gymbie-endu-tab'); return TABS.includes(v) ? v : 'next'; } catch (e) { return 'next'; } })();
let openSid = null; // training die nu in een venster openstaat
let confirmKey = null;
let pickSid = null; // training waarvoor je nu kiest welke gelogde training erbij hoort (1.22.0)

const loc = () => (S.settings.lang === 'en' ? 'en-GB' : 'nl-NL');
const dShort = (ts) => new Date(ts).toLocaleDateString(loc(), { day: 'numeric', month: 'short' });
const dWeek = (ts) => new Date(ts).toLocaleDateString(loc(), { weekday: 'short', day: 'numeric', month: 'short' });
function fmtRange(a, b) {
  if (!E.isISO(a) || !E.isISO(b)) return '';
  const A1 = new Date(keyTs(a));
  const B1 = new Date(keyTs(b));
  return A1.getMonth() === B1.getMonth() ? `${A1.getDate()}–${B1.getDate()} ${B1.toLocaleDateString(loc(), { month: 'short' })}` : `${dShort(A1)} – ${dShort(B1)}`;
}
const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / DAY);
const distShow = (sp, v) => (sp === 'swim' ? `${fmtBig(Math.round(v / 25) * 25)} m` : `${E.fmtKm(v)} km`);

// ---------- Kop met de schakelaar ----------
export function modeTitle() {
  if (!E.enduOn()) return `<h1>${t('tabTraining')}</h1>`;
  const en = E.enduMode();
  return `<h1 class="mode-h"><button class="${en ? '' : 'on'}" data-a="setMode" data-m="gym" aria-pressed="${!en}">${t('modeGym')}</button><button class="${en ? 'on' : ''}" data-a="setMode" data-m="endu" aria-pressed="${en}">${t('modeEndu')}</button></h1>`;
}
A.setMode = (el) => {
  const en = el.dataset.m === 'endu';
  if (en === E.enduMode()) return;
  E.setEnduMode(en);
  render({ y: 0 });
};

export const fbHTML = (list) => (list.length ? `<div class="en-fb">${list.map((f) => `<span class="en-fbc k-${f.k}">${f.k === 'good' ? icon('check', 'xs') : f.k === 'warn' || f.k === 'bad' ? icon('warn', 'xs') : f.k === 'info' ? icon('info', 'xs') : ''}${esc(f.t)}</span>`).join('')}</div>` : '');

// ---------- Kaartje in Gym-modus: de volgende duurtraining ----------
export function enduMini() {
  if (!E.enduOn()) return '';
  const plan = E.activePlan();
  if (!plan) return '';
  const idx = E.logIndex(plan.id);
  const next = E.nextOpen(plan, idx);
  if (!next) return '';
  const tk = E.todayKey();
  if (E.isISO(next.week.start) && next.week.start > tk) return '';
  const sp = E.enSport(next);
  const date = E.sessDate(next);
  const when = date ? dWeek(date) : E.isISO(next.week.end) ? t('enUntil', { date: dWeek(keyTs(next.week.end)) }) : '';
  return `<button class="card en-minicard" data-a="enGoNext"><span class="en-dot sp-${sp}">${icon(E.enSportIcon(sp), 'sm')}</span><span class="lr-main"><b>${t('modeEndu')} · ${esc(E.enSportName(next))} ${E.minsTxt(next)} min</b><small>${esc(t('enWeekN', { n: next.week.n }))}${when ? ' · ' + esc(when) : ''}</small></span>${icon('chevR', 'sm muted')}</button>`;
}
A.enGoNext = () => { E.setEnduMode(true); setSub('next'); };

// ---------- Hoofdscherm Duur ----------
function setSub(v) {
  sub = v;
  try { localStorage.setItem('gymbie-endu-tab', v); } catch (e) { /* privémodus */ }
  render({ y: 0 });
}
A.enTab = (el) => setSub(el.dataset.v);

export function enduView() {
  const plan = E.activePlan();
  const head = `<header class="big-head">${modeTitle()}<button class="icon-btn en-more" data-a="enMenu" aria-label="${t('more')}">${icon('more')}</button></header>`;
  if (!plan) {
    return `${head}<div class="card empty en-empty">${icon('route', 'lg')}<h3>${t('enEmptyTitle')}</h3><p class="muted">${t('enEmptyText')}</p>
      <div class="empty-btns"><button class="btn primary" data-a="enImport">${icon('upload', 'sm')} ${t('enImport')}</button><button class="btn secondary" data-a="enPrompt">${icon('copy', 'sm')} ${t('enPromptBtn')}</button></div></div>
      <p class="hint">${t('enEmptyHow')}</p>`;
  }
  if (garminConnected()) setTimeout(() => runSync(), 300); // nieuwe trainingen uit Garmin (hoogstens eens per kwartier)
  const idx = E.logIndex(plan.id);
  const tabs = `<div class="seg en-tabs">${TABS.map((v) => `<button class="${sub === v ? 'on' : ''}" data-a="enTab" data-v="${v}">${t('enTab_' + v)}</button>`).join('')}</div>`;
  let body;
  if (sub === 'schema') body = viewSchema(plan, idx);
  else if (sub === 'progress') body = viewProgress(plan, idx);
  else if (sub === 'routes') body = viewRoutes(plan);
  else body = viewNext(plan, idx);
  return head + tabs + body;
}

// ---------- Volgende ----------
function viewNext(plan, idx) {
  const all = E.sessionsOf(plan);
  const next = E.nextOpen(plan, idx);
  const cw = E.calendarWeek(plan);
  const cnt = E.planCount(plan, idx);
  const doneN = all.filter((s) => !s.opt && (idx.get(s.id) || {}).st === 'done').length;
  let h = garminNotice() + planCard(plan, idx, all, next, cw, doneN, cnt);
  if (!next) {
    return h + `<div class="card"><h3 class="en-h3">${t('enFinished')}</h3><p class="muted small">${t('enFinishedText', { n: cnt.total, done: doneN })}${cnt.optDone ? ' ' + esc(t('enOptExtra', { n: cnt.optDone })) : ''}</p>
      <div class="en-actions"><button class="btn secondary small" data-a="enTab" data-v="progress">${t('enTab_progress')}</button><button class="btn secondary small" data-a="enImport">${icon('upload', 'sm')} ${t('enNewPlan')}</button></div></div>`;
  }
  if (cw && next.week.n < cw.n) {
    const d = cw.n - next.week.n;
    h += `<div class="warn-box en-behind">${icon('warn', 'sm')}<div><b>${t(d === 1 ? 'enBehind1' : 'enBehindN', { n: d })}</b> ${t('enBehindText', { n: cw.n })}
      <div><button class="btn small secondary" data-a="enSkipMissed">${t('enSkipMissed')}</button></div></div></div>`;
  }
  h += recoveryCard();
  h += sessionCard(next, plan, idx, { hero: true });
  // Optionele trainingen uit een week die al voorbij is laten we weg (die zijn niet "gemist")
  const tk = E.todayKey();
  const after = all.filter((s) => !idx.has(s.id) && s.id !== next.id && !(s.opt && E.isISO(s.week.end) && s.week.end < tk)).slice(0, 2);
  if (after.length) h += `<div class="card"><h3 class="en-h3">${t('enAfter')}</h3><div class="en-minis">${after.map((s) => miniRow(s)).join('')}</div></div>`;
  const last = E.doneList(plan, idx).find((x) => x.l.st === 'done');
  if (last) h += `<div class="card"><h3 class="en-h3">${t('enLastDone')}</h3>${miniRow(last.s, last.l)}${fbHTML(E.feedback(last.l, last.s, plan))}</div>`;
  return h;
}

function planCard(plan, idx, all, next, cw, doneN, cnt) {
  const sports = new Set(all.map((s) => E.enSport(s)));
  const cols = (plan.weeks || []).map((w) => {
    const cells = (w.sessions || []).map((s) => {
      const l = idx.get(s.id);
      const st = l ? (l.st === 'skip' ? 'skip' : 'done') : '';
      const sp = E.enSport(s);
      const lbl = `${t('enWeekN', { n: w.n })} · ${E.enSportName(s)} ${E.minsTxt(s)} min${s.opt ? ' · ' + t('enOpt') : ''}${l ? ' · ' + t(st === 'skip' ? 'enSkipped' : 'planDone') : ''}`;
      return `<button class="en-cell sp-${sp} ${st}${s.opt ? ' opt' : ''} ${next && next.id === s.id ? 'next' : ''}" data-a="enOpen" data-sid="${esc(s.id)}" aria-label="${esc(lbl)}"></button>`;
    }).join('');
    return `<div class="en-col ${cw && cw.n === w.n ? 'now' : ''}">${cells}<span class="en-col-n">${w.n}</span></div>`;
  }).join('');
  const legend = ['run', 'bike', 'swim', 'strength', 'other'].filter((sp) => sports.has(sp))
    .map((sp) => `<span><i class="en-lg sp-${sp}"></i>${esc(E.enSportName({ sport: sp }))}</span>`).join('');
  return `<div class="card en-plan">
    <div class="en-plan-top"><div class="lr-main"><span class="en-eyebrow">${t('enYourPlan')}</span><b class="en-plan-title">${esc(plan.title)}</b>${plan.subtitle ? `<small>${esc(plan.subtitle)}</small>` : ''}</div>
      <div class="en-count"><b>${doneN}</b><small>${t('enOfDone', { n: cnt.total })}</small>${cnt.optDone ? `<small class="en-count-opt">${esc(t('enOptPlus', { n: cnt.optDone }))}</small>` : ''}</div></div>
    <div class="en-map-wrap"><div class="en-map" style="--weeks:${(plan.weeks || []).length}">${cols}</div></div>
    <div class="en-legend">${legend}${cnt.optTotal ? `<span><i class="en-lg opt"></i>${t('enOpt')}</span>` : ''}<span><i class="en-lg skip"></i>${t('enSkipped')}</span><span><i class="en-lg next"></i>${t('enNext')}</span></div>
    ${cw ? `<p class="en-today">${icon('calendar', 'xs')} ${esc(t('enTodayWeek', { day: dWeek(Date.now()), n: cw.n, range: fmtRange(cw.start, cw.end) }))}</p>` : ''}
  </div>`;
}

function miniRow(s, l) {
  const sp = E.enSport(s);
  let sub2;
  if (l && l.s) {
    const x = l.s;
    sub2 = [dWeek(x.end || x.start), `${Math.round(cardioDur(x) / 60000)} min`, x.dist ? distShow(sp, sp === 'swim' ? x.dist : x.dist / 1000) : '', x.hr ? `${x.hr} bpm` : ''].filter(Boolean).join(' · ');
  } else if (l) {
    sub2 = `${dWeek(keyTs(l.date))} · ${t(l.st === 'skip' ? 'enSkipped' : 'planDone')}`;
  } else {
    const date = E.sessDate(s);
    sub2 = [t('enWeekN', { n: s.week.n }), date ? dWeek(date) : s.week.start ? fmtRange(s.week.start, s.week.end) : '', s.test || ''].filter(Boolean).join(' · ');
  }
  if (s.opt && !l) sub2 = `${t('enOpt')} · ${sub2}`;
  return `<button class="en-mini${s.opt ? ' opt' : ''}" data-a="enOpen" data-sid="${esc(s.id)}"><span class="en-dot sp-${sp}">${icon(E.enSportIcon(sp), 'sm')}</span><span class="lr-main"><b>${esc(E.enSportName(s))}${s.title && !l ? ' · ' + esc(s.title) : ''}</b><small>${esc(sub2)}</small></span><span class="en-mini-end">${E.minsTxt(s)}′</span></button>`;
}

// ---------- Eén training ----------
function sessionCard(sess, plan, idx, { hero = false } = {}) {
  const sp = E.enSport(sess);
  const w = sess.week;
  const l = idx.get(sess.id);
  const pi = E.phaseIdx(plan, w.n);
  const phase = pi >= 0 ? plan.phases[pi] : null;
  const z = plan.zones && plan.zones[sp];
  const dist = E.distanceInfo(sess, plan);
  const eyebrow = [hero ? t('enNextTraining') : null, t('enWeekN', { n: w.n }), w.start ? fmtRange(w.start, w.end) : null, phase ? phase.name : null].filter(Boolean).join(' · ');
  const tag = l ? (l.st === 'skip' ? `<span class="en-tag skip">${t('enSkipped')}</span>` : `<span class="en-tag done">${icon('check', 'xs')} ${esc(t('enDoneOn', { date: dShort(keyTs(l.date)) }))}</span>`) : '';
  return `<article class="card en-sess sp-${sp}${hero ? ' hero' : ''}">
    <div class="en-sess-head"><span class="en-eyebrow">${esc(eyebrow)}</span>${sess.opt ? `<span class="en-tag opt">${t('enOpt')}</span>` : ''}${sess.test ? `<span class="en-tag test">${esc(sess.test)}</span>` : ''}${tag}</div>
    ${sess.opt && !l ? `<p class="en-note en-opt-note">${t('enOptNote')}</p>` : ''}
    <div class="en-sess-grid">
      <div class="en-sess-main">
        <div class="en-sport">${icon(E.enSportIcon(sp))}<span>${esc(E.enSportName(sess))}</span></div>
        <div class="en-big"><b>${E.minsTxt(sess)}</b><span>min</span></div>
        ${sess.title ? `<p class="en-title">${esc(sess.title)}</p>` : ''}
        ${stepsHTML(sess)}
        ${!l ? whenHTML(sess, plan, idx) : ''}
      </div>
      ${!l && (dist || sess.dist) ? distBox(sess, dist) : ''}
    </div>
    ${z ? hrHTML(z, sp, plan) : ''}
    ${dist && sp !== 'swim' && !l ? adviceHTML(sess, dist) : ''}
    ${sess.test && plan.test && plan.test.description ? `<div class="en-callout"><b>${esc(sess.test)}:</b> ${esc(plan.test.description)}${plan.test.goal ? ' ' + esc(t('enTestGoal', { goal: plan.test.goal })) : ''}</div>` : ''}
    ${w.note && w.note !== sess.test ? `<p class="en-note">${t('enThisWeek')}: ${esc(w.note)}</p>` : ''}
    ${phase && phase.focus && hero ? `<p class="en-note">${esc(t('enPhase', { n: pi + 1, name: phase.name }))}: ${esc(phase.focus)}</p>` : ''}
    ${guideHTML(sp, plan, hero)}
    ${l ? logSumHTML(l, sess, plan) : pickSid === sess.id ? '' : linkHTML(sess, plan)}
    ${pickSid === sess.id ? pickHTML(sess, plan, !!(l && l.s)) : actionsHTML(sess, l)}
  </article>`;
}

function stepsHTML(sess) {
  const steps = (sess.steps || []).filter((s) => s.minutes > 0);
  if (!steps.length) return '';
  return `<div class="en-steps" aria-hidden="true">${steps.map((s) => `<i class="${s.kind === 'easy' ? 'easy' : ''}" style="flex:${s.minutes}"></i>`).join('')}</div>
    <div class="en-step-l">${steps.map((s) => `<span><b>${s.minutes}</b> min ${esc((s.label || '').toLowerCase())}</span>`).join('')}</div>`;
}

function whenHTML(sess, plan, idx) {
  const today = startOfDay(Date.now());
  const date = E.sessDate(sess);
  const endTs = E.isISO(sess.week.end) ? keyTs(sess.week.end) : null;
  let until = endTs ? ` · ${t('enUntilShort')} <b>${esc(dWeek(endTs))}</b>` : '';
  if (date) {
    const lbl = date === today ? t('enToday') : dWeek(date);
    const past = date < today;
    return `<div class="en-when">${icon('calendar', 'xs')}<span>${t(past ? 'enWasPlanned' : 'enPlannedOn')} <b>${esc(lbl)}</b>${past && endTs && startOfDay(endTs) >= today ? until : ''}</span></div>`;
  }
  let why = '';
  let from = `${t('enCan')} <b>${t('enTodayLow')}</b>`;
  const rd = plan.restDays;
  if (rd) {
    const last = E.doneList(plan, idx).find((x) => x.l.st === 'done');
    if (last) {
      const lt = keyTs(last.l.date);
      if (daysBetween(lt, today) <= rd) {
        const early = startOfDay(addDays(lt, rd + 1));
        from = endTs && early === startOfDay(endTs) ? `${t('enOnlyOn')} <b>${esc(dWeek(early))}</b>` : `${t('enEarliest')} <b>${esc(dWeek(early))}</b>`;
        if (endTs && early >= startOfDay(endTs)) until = '';
        why = `<p class="en-why">${esc(t('enRestWhy', { n: rd, what: E.enSportName(last.s).toLowerCase(), date: dWeek(lt) }))}</p>`;
      }
    }
  }
  return `<div class="en-when">${icon('calendar', 'xs')}<span>${from}${until}</span></div>${why}`;
}

function distBox(sess, dist) {
  const sp = E.enSport(sess);
  if (sess.dist) {
    return `<div class="en-dist"><span class="en-lbl">${t('enDistance')}</span><b>${esc(distShow(sp, sp === 'swim' ? sess.dist : sess.dist / 1000))}</b><small>${t('enDistFromPlan')}</small></div>`;
  }
  const same = Math.abs(dist.hi - dist.lo) < (sp === 'swim' ? 25 : 0.05);
  const v = same ? distShow(sp, dist.mid) : sp === 'swim' ? `${fmtBig(Math.round(dist.lo / 25) * 25)}–${distShow(sp, dist.hi)}` : `${E.fmtKm(dist.lo)}–${distShow(sp, dist.hi)}`;
  const p = E.paceShow(sp, dist.pace.v);
  return `<div class="en-dist"><span class="en-lbl">${t(sp === 'swim' ? 'enDistance' : 'enDistLap')}</span><b>${esc(v)}</b><small>${esc(t('enAtPace', { pace: p.v + ' ' + p.u }))} ${esc(dist.pace.src)}.</small></div>`;
}

function hrHTML(z, sp, plan) {
  const lo = Math.min(110, z.min - 15);
  const hi = 200;
  const pct = (v) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
  const zones = sp === 'run' && Array.isArray(plan.garminZones) ? plan.garminZones : [];
  const cap = z.alarm || null;
  const ticks = [120, 140, 160, 180, 200].filter((x) => x > lo);
  return `<div class="en-hr">
    <div class="en-hr-top"><span class="en-lbl">${t('enHeartRate')}</span><b>${z.min}–${z.max} bpm</b>${cap ? `<small>${esc(t('enAlarmAt', { n: cap }))}</small>` : ''}</div>
    <div class="en-gauge" role="img" aria-label="${esc(t('enGaugeAria', { min: z.min, max: z.max }))}">
      <div class="en-track">${zones.map((g) => `<i class="z${g.zone}" style="left:${pct(g.min)}%;width:${pct(g.max + 1) - pct(g.min)}%"></i>`).join('')}</div>
      <div class="en-band" style="left:${pct(z.min)}%;width:${pct(z.max) - pct(z.min)}%"></div>
      ${cap ? `<div class="en-alarm" style="left:${pct(cap)}%"></div>` : ''}
      ${ticks.map((x) => `<span class="en-tick" style="left:${pct(x)}%">${x}</span>`).join('')}
    </div>
    ${zones.length ? `<div class="en-zkey">${zones.map((g) => `<span><i class="z${g.zone}"></i>Z${g.zone} ${g.min}–${g.max}</span>`).join('')}</div>` : ''}
  </div>`;
}

function adviceHTML(sess, dist) {
  const sp = E.enSport(sess);
  const lo = sess.minutes;
  const hi = Math.max(sess.maxMinutes || lo, lo);
  const rs = ((S.endu && S.endu.routes) || []).filter((r) => r.km > 0 && (r.sport === sp || r.sport === 'both'));
  if (!rs.length) return `<p class="en-why">${t('enNoRoutes')}</p>`;
  const rows = rs.map((r) => {
    const lap = dist.minutesFor(r.km);
    const n = Math.max(1, Math.round(dist.mid / r.km));
    const totMin = n * lap;
    const diff = totMin < lo ? totMin - lo : totMin > hi ? totMin - hi : 0;
    const dKm = Math.abs(n * r.km - (diff > 0 ? dist.hi : dist.lo));
    return { r, n, totMin, diff, dKm };
  }).sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff)).slice(0, 3);
  const fit = (x) => (Math.abs(x.diff) <= 3 ? `<small class="ok">${icon('check', 'xs')} ${t('enFits')}</small>`
    : x.diff > 0 ? `<small class="warn">${esc(t('enTooLong', { n: Math.round(x.diff), km: E.fmtKm(x.dKm) }))}</small>`
      : `<small class="warn">${esc(t('enTooShort', { n: Math.round(-x.diff), km: E.fmtKm(x.dKm) }))}</small>`);
  return `<div class="en-advice"><span class="en-lbl">${t('enWhichRoute')}</span>
    ${rows.map((x, i) => `<div class="en-route ${i === 0 && Math.abs(x.diff) <= 6 ? 'best' : ''}"><span class="lr-main"><b>${esc(x.r.name)}${i === 0 && Math.abs(x.diff) <= 6 ? ` <em>${t('enBest')}</em>` : ''}</b><small>${esc(t(x.n === 1 ? 'enLaps1' : 'enLapsN', { n: x.n, km: E.fmtKm(x.r.km), min: Math.round(x.totMin) }))}</small>${fit(x)}</span></div>`).join('')}
    <p class="en-why">${esc(t('enTurnAt', { km: E.fmtKm(dist.mid / 2) }))}</p></div>`;
}

function guideHTML(sp, plan, hero) {
  const g = plan.guidance || {};
  const items = g[sp] || [];
  const parts = [];
  if (items.length) parts.push(`<details class="en-guide" ${hero ? 'open' : ''}><summary>${t('enHowTo')}</summary><ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`);
  if ((g.rules || []).length) parts.push(`<details class="en-guide"><summary>${t('enRecovery')}</summary><ul>${g.rules.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`);
  if ((g.avoid || []).length) parts.push(`<details class="en-guide"><summary>${t('enAvoid')}</summary><ul>${g.avoid.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`);
  return parts.join('');
}

function logSumHTML(l, sess, plan) {
  if (l.st === 'skip') return `<p class="en-why">${esc(t('enSkippedOn', { date: dWeek(keyTs(l.date)) }))}</p>`;
  const s = l.s;
  if (!s) return `<p class="en-why">${esc(t('enDoneOn', { date: dWeek(keyTs(l.date)) }))}</p>`;
  const sp = E.enSport(sess);
  const mins = cardioDur(s) / 60000;
  const st = [[t('duration'), `${Math.round(mins)} min`]];
  if (s.dist) st.push([t('cdDist'), distShow(sp, sp === 'swim' ? s.dist : s.dist / 1000)]);
  if (s.dist && mins) {
    const p = sp === 'bike' ? E.paceShow('bike', (s.dist / 1000) / (mins / 60)) : sp === 'swim' ? E.paceShow('swim', (mins * 60) / (s.dist / 100)) : E.paceShow('run', (mins * 60) / (s.dist / 1000));
    st.push([sp === 'bike' ? t('cdSpeed') : t('cdPace'), `${p.v} ${p.u}`]);
  }
  if (s.hr) st.push([t('enAvgHr'), String(s.hr)]);
  if (s.hrMax) st.push([t('enMaxHr'), String(s.hrMax)]);
  if (s.testPace) st.push([t('enTestRes'), `${E.fmtPace(s.testPace)}/km`]);
  if (s.feel) st.push([t('cdFeel'), t('feel_' + s.feel)]);
  return `<div class="en-logsum">
    <span class="en-lbl">${esc(t('enDoneOn', { date: dWeek(s.end || s.start) }))}${s.src === 'garmin' ? ' · Garmin' : ''}</span>
    <div class="en-stats">${st.map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>
    ${fbHTML(E.feedback(l, sess, plan))}
    ${s.note ? `<p class="en-note">${esc(s.note)}</p>` : ''}
  </div>`;
}

// Eén gelogde training om te koppelen; staat hij nu bij een andere training, dan zie je welke (en verplaats je hem)
function candRow(sess, x) {
  const sp = E.enSport(sess);
  const s = x.s;
  const sub = [dWeek(s.end || s.start), `${Math.round(cardioDur(s) / 60000)} min`, s.hr ? s.hr + ' bpm' : ''].filter(Boolean).join(' · ');
  const now = x.other ? `<small class="en-now">${esc(t('enNowAt', { what: `${t('enWeekN', { n: x.other.sess.week.n })} · ${E.enSportName(x.other.sess)} ${E.minsTxt(x.other.sess)} min` }))}</small>` : '';
  return `<button class="en-mini" data-a="enLink" data-sid="${esc(sess.id)}" data-id="${s.id}"><span class="en-dot sp-${sp}">${icon(sp, 'sm')}</span><span class="lr-main"><b>${esc(s.name)}</b><small>${esc(sub)}</small>${now}</span><span class="link small">${t(x.other ? 'enMoveBtn' : 'enLinkBtn')}</span></button>`;
}

// Al gelogde cardio (bijv. via de Cardio-knop in Gym of van Garmin) die bij deze open training kan horen.
// Staat er een bij een andere training van die week, dan een knop om hem hierheen te halen.
function linkHTML(sess, plan) {
  const c = E.linkCandidates(sess, plan);
  if (!c.length) return '';
  const free = c.filter((x) => !x.other);
  return `<div class="en-linkbox">${free.length ? `<span class="en-lbl">${t('enLinkHint')}</span>${free.map((x) => candRow(sess, x)).join('')}` : ''}
    ${free.length < c.length ? `<button class="link small en-pick-link" data-a="enPick" data-sid="${esc(sess.id)}">${t('enPickWrong')}</button>` : ''}</div>`;
}

// Kiezen welke gelogde training bij deze training hoort (alle trainingen van die sport in die week)
function pickHTML(sess, plan, linked) {
  const c = E.linkCandidates(sess, plan);
  return `<div class="en-linkbox en-pick"><span class="en-lbl">${t('enPickHint')}</span>
    ${c.length ? c.map((x) => candRow(sess, x)).join('') : `<p class="en-why">${t('enPickEmpty')}</p>`}
    <div class="en-actions">${linked ? `<button class="btn ghost small" data-a="enPickNone" data-sid="${esc(sess.id)}">${t('enPickNone')}</button>` : ''}<button class="btn secondary small" data-a="enPickCancel">${t('cancel')}</button></div></div>`;
}

function actionsHTML(sess, l) {
  const sid = esc(sess.id);
  const cardio = E.isCardioSport(E.enSport(sess));
  if (!l) {
    return `<div class="en-actions"><button class="btn primary small" data-a="${cardio ? 'enLog' : 'enMarkDone'}" data-sid="${sid}">${icon('check', 'sm')}<span>${t(cardio ? 'enDoneBtn' : 'planDone')}</span></button><button class="btn secondary small" data-a="enSkip" data-sid="${sid}">${t('enSkip')}</button></div>`;
  }
  if (l.st === 'skip') {
    return `<div class="en-actions"><button class="btn secondary small" data-a="${cardio ? 'enLog' : 'enMarkDone'}" data-sid="${sid}">${t('enDoneAnyway')}</button><button class="btn ghost small" data-a="enUnmark" data-sid="${sid}">${t('enUnskip')}</button></div>`;
  }
  if (l.s) {
    const conf = confirmKey === 'unlink:' + sess.id;
    return `<div class="en-actions"><button class="btn secondary small" data-a="enOpenSess" data-id="${l.s.id}">${t('enViewSession')}</button><button class="btn secondary small" data-a="enPick" data-sid="${sid}">${t('enPickOther')}</button><button class="btn ghost small ${conf ? 'danger' : ''}" data-a="enUnlink" data-sid="${sid}" data-id="${l.s.id}">${t(conf ? 'enUnlinkSure' : 'enUnlink')}</button></div>`;
  }
  return `<div class="en-actions"><button class="btn ghost small" data-a="enUnmark" data-sid="${sid}">${t('enNotDone')}</button></div>`;
}

// ---------- Venster met één training ----------
function sheetHTML(sid) {
  const plan = E.activePlan();
  const sess = plan && E.findSess(plan, sid);
  if (!sess) return '';
  return `<div class="en-sheet">${sessionCard(sess, plan, E.logIndex(plan.id))}<button class="as-cancel" data-a="closeSheet">${t('close')}</button></div>`;
}
A.enOpen = (el) => {
  const sid = el.dataset.sid;
  if (openSid && sheetEl()) closeSheet();
  const html = sheetHTML(sid);
  if (!html) return;
  openSid = sid;
  openSheet(html, { cls: 'en-sheet-wrap', onClose: () => { openSid = null; confirmKey = null; pickSid = null; } });
};
function refresh() {
  render();
  if (openSid && sheetEl()) updateSheet(sheetHTML(openSid));
}
const ctx = (el) => {
  const plan = E.activePlan();
  const sess = plan && E.findSess(plan, el.dataset.sid);
  return sess ? { plan, sess } : null;
};

A.enLog = (el) => {
  const c = ctx(el);
  if (!c) return;
  if (openSid && sheetEl()) closeSheet();
  go(`cardio/ep/${encodeURIComponent(c.plan.id)}/${encodeURIComponent(c.sess.id)}`);
};
A.enMarkDone = async (el) => {
  const c = ctx(el);
  if (!c) return;
  await E.setMark(c.plan.id, c.sess.id, { st: 'done', date: E.todayKey() });
  toast(t('planDone'), 'check');
  refresh();
};
A.enSkip = async (el) => {
  const c = ctx(el);
  if (!c) return;
  await E.setMark(c.plan.id, c.sess.id, { st: 'skip', date: E.todayKey() });
  toast(t('enSkipped'));
  refresh();
};
A.enUnmark = async (el) => {
  const c = ctx(el);
  if (!c) return;
  await E.setMark(c.plan.id, c.sess.id, null);
  refresh();
};
A.enSkipMissed = async () => {
  const plan = E.activePlan();
  const cw = plan && E.calendarWeek(plan);
  if (!cw) return;
  const idx = E.logIndex(plan.id);
  S.endMarks = { ...(S.endMarks || {}) };
  E.sessionsOf(plan).filter((s) => s.week.n < cw.n && !idx.has(s.id) && !s.opt).forEach((s) => { S.endMarks[E.epKey(plan.id, s.id)] = { st: 'skip', date: E.todayKey() }; });
  await persist('endMarks');
  toast(t('enFromWeek', { n: cw.n }));
  render();
};
A.enOpenSess = (el) => {
  if (openSid && sheetEl()) closeSheet();
  go('session/' + el.dataset.id);
};
// Los van het schema (blijft in je historie). Bij Garmin ook het automatische doel ("Week 3 · 60 min") weg.
async function unlinkSess(s) {
  const ns = { ...s };
  delete ns.ep;
  if (ns.src === 'garmin') ns.goal = '';
  await putSession(ns);
}
A.enLink = async (el) => {
  const c = ctx(el);
  const s = S.sessions.find((x) => x.id === el.dataset.id);
  if (!c || !s) return;
  const key = E.epKey(c.plan.id, c.sess.id);
  const moved = !!E.epOf(s); // stond bij een andere training: die is daarna weer open
  // Wat hier eerst bij hoorde, raakt los
  for (const o of S.sessions.filter((x) => x.ep === key && x.id !== s.id)) await unlinkSess(o);
  await putSession({ ...s, ep: key, ...(s.src === 'garmin' ? { goal: E.epGoal(c.sess) } : {}) });
  // Een eerdere markering (overgeslagen) is nu niet meer nodig
  if ((S.endMarks || {})[key]) await E.setMark(c.plan.id, c.sess.id, null);
  pickSid = null;
  toast(t(moved ? 'enMoved' : 'enLinked'), 'check');
  refresh();
};
A.enUnlink = async (el) => {
  const key = 'unlink:' + el.dataset.sid;
  if (confirmKey !== key) { confirmKey = key; refresh(); setTimeout(() => { if (confirmKey === key) { confirmKey = null; refresh(); } }, 4000); return; }
  confirmKey = null;
  const s = S.sessions.find((x) => x.id === el.dataset.id);
  if (!s) return;
  await unlinkSess(s);
  toast(t('enUnlinked'));
  refresh();
};
// Kiezen welke gelogde training bij deze training hoort
A.enPick = (el) => {
  pickSid = el.dataset.sid;
  confirmKey = null;
  refresh();
};
A.enPickCancel = () => {
  pickSid = null;
  refresh();
};
A.enPickNone = async (el) => {
  const c = ctx(el);
  pickSid = null;
  if (!c) { refresh(); return; }
  const key = E.epKey(c.plan.id, c.sess.id);
  for (const o of S.sessions.filter((x) => x.ep === key)) await unlinkSess(o);
  toast(t('enUnlinked'));
  refresh();
};

// ---------- Schema ----------
function viewSchema(plan, idx) {
  const cw = E.calendarWeek(plan);
  const next = E.nextOpen(plan, idx);
  const z = plan.zones || {};
  const zl = ['run', 'bike', 'swim'].filter((sp) => z[sp]).map((sp) => `${E.enSportName({ sport: sp })} ${z[sp].min}–${z[sp].max}${z[sp].alarm ? ` (${t('enAlarmShort')} ${z[sp].alarm})` : ''}`).join(' · ');
  let h = `<div class="card en-plan">
    <span class="en-eyebrow">${t('enActivePlan')}</span><b class="en-plan-title">${esc(plan.title)}</b>
    <small class="muted">${esc([plan.subtitle, E.isISO(plan.start) && E.isISO(plan.end) ? `${dShort(keyTs(plan.start))} – ${dShort(keyTs(plan.end))} ${plan.end.slice(0, 4)}` : ''].filter(Boolean).join(' · '))}</small>
    ${zl ? `<p class="small en-zl"><b>${t('enHeartRate')}:</b> ${esc(zl)}</p>` : ''}
    ${plan.restDays ? `<p class="small en-zl">${esc(t('enRestRule', { n: plan.restDays }))}</p>` : ''}
    <div class="en-actions"><button class="btn secondary small" data-a="enImport">${icon('upload', 'sm')}<span>${t('enImportNew')}</span></button></div>
  </div>`;
  let rows = '';
  let lastPh = -2;
  (plan.weeks || []).forEach((w) => {
    const pi = E.phaseIdx(plan, w.n);
    if (pi !== lastPh && pi >= 0) {
      const p = plan.phases[pi];
      rows += `<div class="en-phase"><span class="en-ph-n p${(pi % 4) + 1}">${pi + 1}</span><div class="lr-main"><b>${esc(p.name)} <small>${esc(t('enWeeksRange', { a: p.weeks[0], b: p.weeks[1] }))}</small></b>${p.focus ? `<small>${esc(p.focus)}</small>` : ''}</div></div>`;
    }
    lastPh = pi;
    const chips = (w.sessions || []).map((s) => {
      const l = idx.get(s.id);
      const st = l ? (l.st === 'skip' ? 'skip' : 'done') : '';
      const sp = E.enSport(s);
      const day = s.day ? t('weekdaysShort').split(',')[s.day - 1] + ' ' : '';
      return `<button class="en-chip sp-${sp} ${st}${s.opt ? ' opt' : ''} ${next && next.id === s.id ? 'next' : ''}" data-a="enOpen" data-sid="${esc(s.id)}">${icon(st === 'done' ? 'check' : E.enSportIcon(sp), 'xs')}${esc(day)}${esc(E.enSportName(s))} ${E.minsTxt(s)}${s.test ? ` <em>${esc(s.test)}</em>` : ''}${s.opt ? ` <em>${t('enOptShort')}</em>` : ''}</button>`;
    }).join('');
    const now = cw && cw.n === w.n;
    rows += `<div class="en-week ${now ? 'now' : ''}"><span class="en-wk-n">${w.n}</span><div class="lr-main">
      <div class="en-wk-top"><b>${esc(t('enWeekN', { n: w.n }))}</b>${w.start ? `<small>${esc(fmtRange(w.start, w.end))}</small>` : ''}${now ? `<span class="en-tag now">${t('enThisWeekTag')}</span>` : ''}</div>
      ${w.note ? `<small>${esc(w.note)}</small>` : ''}
      <div class="en-chips">${chips}</div></div></div>`;
  });
  h += `<div class="card en-weeks">${rows}</div>`;
  const list = [...E.plans()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  if (list.length > 1) {
    h += `<h2 class="list-h">${t('enYourPlans')}</h2><div class="list-card">${list.map((p) => {
      const ix = E.logIndex(p.id);
      const c = E.planCount(p, ix);
      const d = E.sessionsOf(p).filter((s) => !s.opt && (ix.get(s.id) || {}).st === 'done').length;
      return `<div class="list-row">${icon('route')}<span class="lr-main">${esc(p.title)}<small>${esc(t('enOfDoneLong', { done: d, n: c.total }) + (c.optDone ? ' ' + t('enOptPlus', { n: c.optDone }) : ''))}</small></span>${p.id === plan.id ? `<span class="en-tag now">${t('planActive')}</span>` : `<button class="btn small secondary" data-a="enUsePlan" data-id="${esc(p.id)}">${t('enUse')}</button>`}</div>`;
    }).join('')}</div>`;
  }
  return h;
}
A.enUsePlan = async (el) => {
  await E.enduSet({ active: el.dataset.id });
  toast(t('enSwitched'), 'check');
  render({ y: 0 });
};

// ---------- Voortgang ----------
function viewProgress(plan, idx) {
  const all = E.sessionsOf(plan);
  const done = all.map((s) => ({ s, l: idx.get(s.id) })).filter((x) => x.l && x.l.st === 'done');
  const withS = done.filter((x) => x.l.s);
  const mins = withS.reduce((a, x) => a + cardioDur(x.l.s) / 60000, 0);
  const km = (sp) => withS.filter((x) => E.enSport(x.s) === sp).reduce((a, x) => a + (x.l.s.dist || 0) / 1000, 0);
  const has = (sp) => all.some((s) => E.enSport(s) === sp);
  const cnt = E.planCount(plan, idx);
  const tiles = [
    `<div class="stat"><div class="stat-v">${done.length - cnt.optDone}<small>/${cnt.total}</small></div><div class="stat-l">${t('enTrainingsDone')}${cnt.optDone ? ' · ' + esc(t('enOptPlus', { n: cnt.optDone })) : ''}</div></div>`,
    `<div class="stat"><div class="stat-v">${Math.round(mins)}</div><div class="stat-l">${t('enMinutesTotal')}</div></div>`,
    ...['run', 'bike'].filter(has).map((sp) => `<div class="stat"><div class="stat-v">${E.fmtKm(km(sp))}</div><div class="stat-l">${t('enKm_' + sp)}</div></div>`),
    ...(has('swim') ? [`<div class="stat"><div class="stat-v">${fmtBig(km('swim') * 1000)}</div><div class="stat-l">${t('enM_swim')}</div></div>`] : []),
  ];
  let h = `<div class="stat-row en-tiles">${tiles.join('')}</div>`;

  if (plan.test && plan.test.weeks && plan.test.weeks.length) {
    const vals = plan.test.weeks.map((n) => {
      const s = all.find((x) => x.week.n === n && x.test);
      const l = s && idx.get(s.id);
      return { n, sec: l && l.s && l.s.testPace };
    });
    const first = vals.find((v) => v.sec);
    const lastV = [...vals].reverse().find((v) => v.sec);
    let verdict = '';
    if (first && lastV && first !== lastV) {
      const gain = first.sec - lastV.sec;
      verdict = fbHTML([{ k: gain >= 20 ? 'good' : 'info', t: t('enTestGain', { a: lastV.n, b: first.n, n: Math.round(gain) }) }]);
    }
    h += `<div class="card"><h3 class="en-h3">${t('enTests')}</h3>${plan.test.description ? `<p class="muted small">${esc(plan.test.description)}</p>` : ''}
      <div class="en-tbl-wrap"><table class="en-tbl"><thead><tr>${vals.map((v) => `<th>${esc(t('enWeekN', { n: v.n }))}</th>`).join('')}${plan.test.goal ? `<th>${t('enGoal')}</th>` : ''}</tr></thead>
      <tbody><tr>${vals.map((v) => `<td>${v.sec ? E.fmtPace(v.sec) : '–'}</td>`).join('')}${plan.test.goal ? `<td class="goal">${esc(plan.test.goal)}</td>` : ''}</tr></tbody></table></div>${verdict}
      ${vals.some((v) => !v.sec && all.some((x) => x.week.n === v.n && x.test && (idx.get(x.id) || {}).s)) ? `<p class="hint">${t('enTestsHint')}</p>` : ''}</div>`;
  }

  const runs = withS.filter((x) => E.enSport(x.s) === 'run' && x.l.s.dist > 0).map((x) => x.l.s).sort((a, b) => a.end - b.end);
  if (has('run')) {
    const pts = runs.map((s) => {
      const sec = cardioDur(s) / 1000 / (s.dist / 1000);
      return { x: s.end, y: Math.round(sec), tip: `<b>${esc(E.fmtPace(sec))} /km</b><span>${esc(dWeek(s.end))}${s.hr ? ' · ' + s.hr + ' bpm' : ''}</span>` };
    });
    h += `<div class="card"><h3 class="en-h3">${t('enPacePerRun')}</h3>${lineChart({ series: [{ name: t('cdPace'), color: 'var(--sp-run)', points: pts }], xFmt: (x) => dShort(x), yFmt: (v) => E.fmtPace(v), emptyText: t('enPaceEmpty') })}${pts.length ? `<p class="hint">${t('enPaceChartHint')}</p>` : ''}</div>`;
  }

  const list = E.doneList(plan, idx);
  h += `<div class="card"><h3 class="en-h3">${t('enLogbook')}</h3>${list.length ? `<div class="en-minis">${list.map(({ s, l }) => `${miniRow(s, l)}${fbHTML(E.feedback(l, s, plan))}`).join('')}</div>` : `<p class="muted small">${t('enLogEmpty')}</p>`}</div>`;

  if (plan.targets && plan.targets.length) {
    const cols = plan.targetCols && plan.targetCols.length === 3 ? plan.targetCols : [t('enNow'), t('enMid'), t('enEnd')];
    h += `<div class="card"><h3 class="en-h3">${t('enTargets')}</h3><div class="en-tbl-wrap"><table class="en-tbl left"><thead><tr><th></th>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${plan.targets.map((x) => `<tr><td><b>${esc(x.metric)}</b></td><td>${esc(x.now || '–')}</td><td>${esc(x.mid || '–')}</td><td>${esc(x.end || '–')}</td></tr>`).join('')}</tbody></table></div></div>`;
  }
  return h;
}

// ---------- Routes en tempo ----------
function viewRoutes(plan) {
  const routes = [...((S.endu && S.endu.routes) || [])].sort((a, b) => a.km - b.km);
  const set = S.endu || {};
  const sports = new Set(E.sessionsOf(plan).map((s) => E.enSport(s)));
  const show = ['run', 'bike', 'swim'].filter((sp) => sports.has(sp) || (sp !== 'swim'));
  const spName = { run: t('enSport_run'), bike: t('enSport_bike'), both: t('enBoth') };
  const lapTxt = (r) => {
    const bits = [];
    if (r.sport !== 'bike') bits.push(t('enLapRun', { n: Math.round((r.km * E.zonePace('run', plan).v) / 60) }));
    if (r.sport !== 'run') bits.push(t('enLapBike', { n: Math.round((r.km / E.zonePace('bike', plan).v) * 60) }));
    return bits.join(' · ');
  };
  const paceCard = (sp) => {
    const p = E.zonePace(sp, plan);
    const ps = E.paceShow(sp, p.v);
    const own = sp === 'run' ? set.runPaceSec : sp === 'bike' ? set.bikeKmh : set.swimPaceSec;
    const ownTxt = own ? (sp === 'bike' ? String(own).replace('.', S.settings.lang === 'en' ? '.' : ',') : E.fmtPace(own)) : '';
    return `<div class="en-pace"><span class="en-lbl">${esc(E.enSportName({ sport: sp }))}</span><b>${esc(ps.v)}<small>${esc(ps.u)}</small></b><small class="muted">${esc(p.src)}</small>
      <div class="en-pace-in"><input class="in" id="en-pace-${sp}" inputmode="decimal" placeholder="${sp === 'bike' ? '25' : sp === 'swim' ? '2:10' : '6:30'}" value="${esc(ownTxt)}" autocomplete="off"><button class="btn small secondary" data-a="enPaceSet" data-sp="${sp}">${t('enPin')}</button>${own ? `<button class="btn small ghost" data-a="enPaceAuto" data-sp="${sp}">${t('enAuto')}</button>` : ''}</div></div>`;
  };
  return `<h2 class="list-h">${t('enRoutes')}</h2>
    <div class="list-card">${routes.length ? routes.map((r) => `<div class="list-row">${r.line ? routeSvg(r.line, { thumb: true, w: 40 }) : icon('route')}<span class="lr-main" ${r.line ? `role="button" data-a="go" data-to="route/${esc(r.id)}"` : ''}>${esc(r.name)}<small>${esc(`${E.fmtKm(r.km)} km · ${spName[r.sport] || ''} · ${lapTxt(r)}`)}</small></span><button class="icon-btn" data-a="enRouteDel" data-id="${r.id}" aria-label="${t('delete')}">${icon('trash', 'sm')}</button></div>`).join('') : `<div class="list-row"><span class="lr-main muted">${t('enNoRoutesYet')}</span></div>`}</div>
    <div class="card en-route-add">
      <label class="field"><span>${t('name')}</span><input id="en-r-name" maxlength="60" placeholder="${esc(t('enRoutePh'))}" autocomplete="off"></label>
      <div class="field-row"><label class="field"><span>${t('enRouteKm')}</span><input id="en-r-km" inputmode="decimal" placeholder="4,2" autocomplete="off"></label>
      <label class="field"><span>${t('enRouteFor')}</span><select id="en-r-sport"><option value="run">${t('enSport_run')}</option><option value="bike">${t('enSport_bike')}</option><option value="both">${t('enBoth')}</option></select></label></div>
      <button class="btn primary btn-block" data-a="enRouteAdd">${icon('plus', 'sm')}<span>${t('enRouteAdd')}</span></button>
    </div>
    <p class="hint">${t('enRoutesHint')}</p>
    <h2 class="list-h">${t('enPaceTitle')}</h2>
    <div class="card en-paces">${show.map(paceCard).join('')}</div>
    <p class="hint">${t('enPaceHint')}</p>`;
}
A.enRouteAdd = async () => {
  const name = (document.getElementById('en-r-name') || {}).value || '';
  const km = parseNum((document.getElementById('en-r-km') || {}).value);
  const sport = (document.getElementById('en-r-sport') || {}).value || 'run';
  if (!name.trim() || !km || km <= 0 || km > 300) { toast(t('enRouteBad'), 'warn'); return; }
  const routes = [...((S.endu && S.endu.routes) || []), { id: uid(), name: name.trim().slice(0, 60), km: Math.round(km * 100) / 100, sport }];
  await E.enduSet({ routes });
  toast(t('enRouteAdded'), 'check');
  render();
};
A.enRouteDel = async (el) => {
  const ok = await confirmDialog({ title: t('enRouteDelQ'), ok: t('delete'), danger: true });
  if (!ok) return;
  await E.enduSet({ routes: ((S.endu && S.endu.routes) || []).filter((r) => r.id !== el.dataset.id) });
  render();
};
A.enPaceSet = async (el) => {
  const sp = el.dataset.sp;
  const v = (document.getElementById('en-pace-' + sp) || {}).value || '';
  if (sp === 'bike') {
    const kmh = parseNum(v);
    if (!kmh || kmh < 8 || kmh > 50) { toast(t('enBikeBad'), 'warn'); return; }
    await E.enduSet({ bikeKmh: Math.round(kmh * 10) / 10 });
  } else {
    const sec = E.parsePace(v);
    if (!sec || (sp === 'run' ? sec < 180 || sec > 900 : sec < 50 || sec > 400)) { toast(t(sp === 'run' ? 'enRunBad' : 'enSwimBad'), 'warn'); return; }
    await E.enduSet(sp === 'run' ? { runPaceSec: sec } : { swimPaceSec: sec });
  }
  toast(t('enPinned'), 'check');
  render();
};
A.enPaceAuto = async (el) => {
  const sp = el.dataset.sp;
  await E.enduSet(sp === 'run' ? { runPaceSec: null } : sp === 'bike' ? { bikeKmh: null } : { swimPaceSec: null });
  toast(t('enAutoOn'));
  render();
};

// ---------- Menu ----------
A.enMenu = async () => {
  const plan = E.activePlan();
  const list = E.plans();
  const v = await actionSheet({
    title: plan ? plan.title : t('modeEndu'),
    options: [
      { label: t('enImport'), value: 'imp', icon: 'upload' },
      { label: t('enPromptBtn'), value: 'prompt', icon: 'copy', sub: t('enPromptSub') },
      garminConnected() ? { label: t('gFetchNow'), value: 'gfetch', icon: 'watch' } : { label: t('gConnectMenu'), value: 'garmin', icon: 'watch', sub: t('gConnectMenuSub') },
      ...(list.length > 1 ? [{ label: t('enOtherPlan'), value: 'pick', icon: 'list' }] : []),
      ...(plan ? [{ label: t('enDeletePlan'), value: 'del', icon: 'trash', danger: true }] : []),
    ],
  });
  if (v === 'imp') A.enImport();
  else if (v === 'prompt') A.enPrompt();
  else if (v === 'gfetch') runSync({ manual: true });
  else if (v === 'garmin') go('garmin');
  else if (v === 'pick') {
    const id = await actionSheet({ title: t('enOtherPlan'), options: list.map((p) => ({ label: p.title, value: p.id, icon: 'route', checked: plan && p.id === plan.id })) });
    if (id) { await E.enduSet({ active: id }); render({ y: 0 }); }
  } else if (v === 'del' && plan) {
    const ok = await confirmDialog({ title: t('enDeletePlanQ'), text: t('enDeletePlanText', { name: plan.title }), ok: t('delete'), danger: true });
    if (!ok) return;
    S.endPlans = E.plans().filter((p) => p.id !== plan.id);
    S.endMarks = Object.fromEntries(Object.entries(S.endMarks || {}).filter(([k]) => !k.startsWith(plan.id + '|')));
    await persist('endPlans', 'endMarks');
    if (S.endu && S.endu.active === plan.id) await E.enduSet({ active: null });
    toast(t('enDeleted'));
    render({ y: 0 });
  }
};

// ---------- Opdracht voor Claude ----------
A.enPrompt = async () => {
  const txt = E.claudePrompt();
  try {
    await navigator.clipboard.writeText(txt);
    toast(t('enPromptCopied'), 'check');
  } catch (e) {
    // Kopiëren mag niet (bijv. geen https): tekst tonen om zelf te selecteren
    openSheet(`<div class="as-title">${t('enPromptBtn')}<small>${t('enPromptManual')}</small></div><textarea class="en-prompt-ta" readonly rows="12">${esc(txt)}</textarea><button class="as-cancel" data-a="closeSheet">${t('close')}</button>`, { cls: 'as' });
  }
};

// ---------- Importeren ----------
let imp = null; // { raws, logs, needStart }

function importHTML() {
  return `<div class="as-title">${t('enImport')}<small>${t('enImpSub')}</small></div>
    <div class="en-imp">
      <ol class="en-steps-list"><li>${t('enImpStep1')}</li><li>${t('enImpStep2')}</li><li>${t('enImpStep3')}</li></ol>
      <button class="btn secondary btn-block" data-a="enPrompt">${icon('copy', 'sm')}<span>${t('enPromptBtn')}</span></button>
      <label class="field"><span>${t('enImpPaste')}</span><textarea id="en-imp-text" rows="6" placeholder='{"title": …, "weeks": […]}' autocomplete="off" spellcheck="false"></textarea></label>
      <label class="btn secondary btn-block en-file">${icon('upload', 'sm')}<span>${t('enImpFile')}</span><input type="file" class="vh" accept=".json,.txt,application/json,text/plain" data-ch="enImpFile"></label>
      <p class="en-err" id="en-imp-err" hidden></p>
      <button class="btn primary btn-block" data-a="enImpRead">${t('enImpRead')}</button>
    </div>`;
}
A.enImport = () => {
  imp = null;
  openSheet(importHTML(), { cls: 'as en-imp-sheet', onClose: () => { imp = null; } });
};
const impErr = (code) => {
  const el = document.getElementById('en-imp-err');
  if (!el) return;
  el.textContent = t(code === 'nojson' ? 'enImpNoJson' : 'enImpNoWeeks');
  el.hidden = false;
};
function readText(text) {
  let parsed;
  try { parsed = E.parseImport(text); } catch (e) { impErr(e.message); return; }
  const normed = [];
  for (const r of parsed.plans) {
    try { normed.push(E.normalizePlan(r)); } catch (e) { /* schema zonder weken overslaan */ }
  }
  if (!normed.length) { impErr('noweeks'); return; }
  imp = { raws: parsed.plans, logs: parsed.logs, needStart: normed.some((p) => !p.start) };
  updateSheet(previewHTML(normed));
}
A.enImpRead = () => readText((document.getElementById('en-imp-text') || {}).value || '');
CH.enImpFile = async (el) => {
  const f = el.files && el.files[0];
  el.value = '';
  if (!f) return;
  if (f.size > 2e6) { impErr('nojson'); return; }
  readText(await f.text());
};

function previewHTML(normed) {
  const counts = (p) => {
    const ss = E.sessionsOf(p);
    const n = {};
    ss.forEach((s) => { const sp = E.enSport(s); n[sp] = (n[sp] || 0) + 1; });
    const nOpt = ss.filter((s) => s.opt).length;
    return Object.entries(n).map(([sp, c]) => `${c} ${E.enSportName({ sport: sp }).toLowerCase()}`).join(', ') + (nOpt ? `; ${t('enOptCount', { n: nOpt })}` : '');
  };
  const nLogs = imp.logs.length;
  return `<div class="as-title">${t('enImpFound')}</div>
    <div class="en-imp">
      ${normed.map((p) => `<div class="card en-prev"><b class="en-plan-title">${esc(p.title)}</b>${p.subtitle ? `<small class="muted">${esc(p.subtitle)}</small>` : ''}
        <dl class="en-facts">
          ${p.start ? `<dt>${t('enPeriod')}</dt><dd>${esc(dShort(keyTs(p.start)))} – ${esc(dShort(keyTs(p.end)))} ${esc(p.end.slice(0, 4))}</dd>` : ''}
          <dt>${t('enWeeks')}</dt><dd>${p.weeks.length}</dd>
          <dt>${t('enTrainings')}</dt><dd>${E.sessionsOf(p).length} (${esc(counts(p))})</dd>
          ${['run', 'bike', 'swim'].filter((sp) => p.zones[sp]).map((sp) => `<dt>${esc(E.enSportName({ sport: sp }))}</dt><dd>${p.zones[sp].min}–${p.zones[sp].max} bpm</dd>`).join('')}
        </dl>
        <ol class="en-pv-weeks">${p.weeks.slice(0, 3).map((w) => `<li><b>${esc(t('enWeekN', { n: w.n }))}</b>: ${esc(w.sessions.map((s) => `${E.enSportName(s)} ${E.minsTxt(s)} min`).join(', ') || '–')}</li>`).join('')}${p.weeks.length > 3 ? `<li class="muted">${esc(t('enAndMore', { n: p.weeks.length - 3 }))}</li>` : ''}</ol>
        ${E.planById(p.id) ? `<p class="hint">${t('enImpReplaces')}</p>` : ''}
      </div>`).join('')}
      ${imp.needStart ? `<label class="field"><span>${t('enImpStart')}</span><input type="date" id="en-imp-start" value="${dayKey(weekStart(Date.now()))}"></label><p class="hint">${t('enImpStartHint')}</p>` : ''}
      ${nLogs ? `<p class="hint">${esc(t('enImpLogs', { n: nLogs }))}</p>` : ''}
      <button class="btn primary btn-block" data-a="enImpUse">${t('enImpUse')}</button>
      <button class="btn ghost btn-block" data-a="enImport">${t('enImpBack')}</button>
    </div>`;
}

A.enImpUse = async () => {
  if (!imp) return;
  const startEl = document.getElementById('en-imp-start');
  const start = startEl && E.isISO(startEl.value) ? dayKey(weekStart(keyTs(startEl.value))) : null;
  let first = null;
  let nSess = 0;
  let nMarks = 0;
  S.endPlans = [...E.plans()];
  for (const raw of imp.raws) {
    let p;
    try { p = E.normalizePlan(raw, raw && raw.start ? null : start); } catch (e) { continue; }
    const rawId = p.id;
    const i = S.endPlans.findIndex((x) => x.id === p.id);
    if (i >= 0) S.endPlans[i] = { ...p, createdAt: S.endPlans[i].createdAt || p.createdAt }; else S.endPlans.push(p);
    if (!first) first = p;
    const logs = imp.logs.filter((l) => !l.plan || l.plan === rawId);
    if (logs.length) {
      const res = E.importLogs(p, logs);
      for (const s of res.sessions) { await putSession(s); nSess++; }
      if (Object.keys(res.marks).length) { S.endMarks = { ...(S.endMarks || {}), ...res.marks }; nMarks += Object.keys(res.marks).length; }
    }
  }
  if (!first) { toast(t('enImpNoWeeks'), 'warn'); return; }
  await persist('endPlans', 'endMarks');
  await E.enduSet({ active: first.id, on: true });
  imp = null;
  closeSheet();
  E.setEnduMode(true);
  sub = 'next';
  toast(nSess || nMarks ? t('enImpDoneLogs', { n: nSess + nMarks }) : t('enImpDone'), 'check');
  go('home', true);
};
