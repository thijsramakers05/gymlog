// Planning: weekoverzicht op Training, routines (weekschema of cyclus), eenmalige weken en losse dagen aanpassen.
import { S, persist } from '../store.js';
import { A, IN, CH, registerView, render, go } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, startOfDay, addDays, weekStart, isoWeek, fmtDateLong, debounce, locale } from '../util.js';
import { gymName, sortedTpls } from '../logic.js';
import {
  SPORTS, isCardio, sportOf, sportName, dayKey, keyTs, weekDays, activeRoutine, routineById, newRoutine, setActive, deleteRoutine,
  setMode, setCycleLen, cycleDay, planFor, setDay, resetDay, moveDay, swapDays, hasPlanning, dayInfo, itemName, itemIcon, itemTpl,
  setOptTarget, routineOptGroups, dayUnits, unitText, unitIcon, groupText, planText,
  isOnce, onceFor, onceOf, routineOn, newOnce, moveOnce,
} from '../plan.js';
import { navBar, notFound } from './shared.js';
import { actionSheet, confirmDialog, promptText, openSheet, updateSheet, toast } from '../ui.js';
import { beginWorkout } from './home.js';

// ---------- Kiezen wat je op een dag doet ----------
export async function pickPlanItem() {
  const tpls = sortedTpls();
  const v = await actionSheet({
    title: t('planAddItem'),
    options: [
      ...tpls.map((x) => ({ label: x.name, value: 'tpl:' + x.id, icon: 'dumbbell', sub: x.gymId ? gymName(x.gymId) : t('allGyms') })),
      ...SPORTS.map((sp) => ({ label: sportName(sp), value: 'cardio:' + sp, icon: sp })),
    ],
  });
  if (!v) return null;
  const [k, id] = String(v).split(':');
  if (k === 'tpl') return { t: 'tpl', id };
  const label = await promptText({ title: sportName(id), text: t('planGoalText'), placeholder: t('planGoalPh_' + id), ok: t('add') });
  if (label === null) return null;
  return { t: 'cardio', sport: id, ...(label ? { label: label.slice(0, 40) } : {}) };
}

// "Wielrennen of rust" bij een los item; "Chest of Back" bij een keuze (zie unitText)
const planLabel = (it) => unitText({ choice: false, it, opt: !!it.opt });
const perText = (g) => t(g.per === 'cycle' ? 'planPerCycle' : 'planPerWeek');
const wdName = (ts) => t('weekdaysLong').split(',')[(new Date(ts).getDay() + 6) % 7];
const shortDate = (ts) => new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
// "21–27 dec" of "28 dec – 3 jan"
function rangeText(ws) {
  const a = new Date(ws);
  const b = addDays(ws, 6);
  return a.getMonth() === new Date(b).getMonth() ? `${a.getDate()}–${shortDate(b)}` : `${shortDate(ws)} – ${shortDate(b)}`;
}

// ---------- Weekoverzicht (op Training) ----------
let wkOff = 0; // 0 = deze week
let sel = null; // geselecteerde dag

function weekLabel(ws) {
  if (wkOff === 0) return t('thisWeek');
  if (wkOff === 1) return t('nextWeek');
  if (wkOff === -1) return t('lastWeek');
  return t('weekN', { n: isoWeek(ws) });
}

function dayCell(d, wd) {
  let ic; let lbl;
  if (d.items.length) {
    const u = d.items[0];
    // Keuze: wat je deed, of de enige optie die over is; anders "Keuze"
    const show = u.s || !u.choice ? u.it : u.left.length === 1 ? u.left[0].it : null;
    ic = icon(show ? itemIcon(show) : 'split', 'sm');
    lbl = (show ? itemName(show) : t('planChoice')) + (d.items.length > 1 ? ` +${d.items.length - 1}` : '');
  } else if (d.extra.length) {
    const s = d.extra[0];
    ic = icon(isCardio(s) ? sportOf(s) : 'dumbbell', 'sm');
    lbl = s.name;
  } else {
    ic = icon('moon', 'sm');
    lbl = t('rest');
  }
  const ok = ['done', 'extra', 'part'].includes(d.state) ? `<i class="pd-ok${d.state === 'part' ? ' part' : ''}">${icon('check')}</i>` : '';
  return `<button class="pd st-${d.state}${d.isToday ? ' today' : ''}${d.ts === sel ? ' sel' : ''}" data-a="planSel" data-ts="${d.ts}" aria-pressed="${d.ts === sel}">
    <span class="pd-wd">${esc(wd)}</span><span class="pd-n">${new Date(d.ts).getDate()}</span>
    <span class="pd-ic">${ic}${ok}</span><span class="pd-lbl">${esc(lbl)}</span></button>`;
}

function itemSub(it) {
  const tpl = itemTpl(it);
  if (tpl) return t('nExercises', { n: tpl.items.length }) + (tpl.gymId && tpl.gymId !== S.settings.gymId ? ' · ' + gymName(tpl.gymId) : '');
  return it.label ? sportName(it.sport) : '';
}

// Knop bij een nog te doen item: vandaag Start (workout), cardio vandaag of eerder Loggen
function itemBtn(d, it, i) {
  if (it.t === 'tpl' && d.isToday) return `<button class="btn small primary" data-a="planStart" data-id="${it.id}">${icon('play', 'sm')}<span>${t('start')}</span></button>`;
  if (it.t === 'cardio' && !d.future) return `<button class="btn small ${d.isToday ? 'primary' : 'secondary'}" data-a="planLog" data-k="${d.key}" data-i="${i}" data-s="${it.sport}">${icon('plus', 'sm')}<span>${t('cdLogBtn')}</span></button>`;
  return '';
}
const doneRow = (it, s) => `<button class="pdp-row done" data-a="openSession" data-id="${s.id}">${icon(itemIcon(it))}<span class="lr-main"><span>${esc(itemName(it))}</span><small>${t('planDone')}${s.name && s.name !== itemName(it) ? ' · ' + esc(s.name) : ''}</small></span>${icon('check', 'sm pdp-ok')}</button>`;
const optCount = (g) => t('planOptLeft', { done: g.hits.length, n: g.n, per: perText(g) });

function unitRows(d, u) {
  if (u.s) return [doneRow(u.it, u.s)];
  const missed = d.past && !d.pre && !u.opt;
  if (u.choice) {
    // Voorbij: één regel voor de hele keuze
    if (d.past) return [`<div class="pdp-row${missed ? ' missed' : ''}">${icon('split')}<span class="lr-main"><span>${esc(unitText(u))}</span>${missed ? `<small>${t('planMissed')}</small>` : ''}</span></div>`];
    const head = `<div class="pdp-or">${icon('split', 'xs')}<span>${u.opt ? t('planPickOneOpt') : t('planPickOne')}${u.opt && u.g ? ' · ' + esc(t('planOptCount', { done: u.g.hits.length, n: u.g.n, per: perText(u.g) })) : ''}</span></div>`;
    const opts = u.left.map((o) => {
      const sub = itemSub(o.it);
      return `<div class="pdp-row or">${icon(itemIcon(o.it))}<span class="lr-main"><span>${esc(itemName(o.it))}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${itemBtn(d, o.it, o.i)}</div>`;
    });
    const gone = u.gone.map((o) => `<div class="pdp-row or skip">${icon(itemIcon(o.it))}<span class="lr-main"><span>${esc(itemName(o.it))}</span><small>${esc(t('planChoiceDone', { day: wdName(o.when) }))}</small></span></div>`);
    return [head, ...opts, ...gone];
  }
  let sub = itemSub(u.it);
  if (u.opt && u.g) sub = optCount(u.g) + (sub ? ' · ' + sub : '');
  return [`<div class="pdp-row${missed ? ' missed' : ''}${u.opt ? ' opt' : ''}">${icon(itemIcon(u.it))}<span class="lr-main"><span>${esc(unitText(u))}</span>${missed ? `<small>${t('planMissed')}${sub ? ' · ' + esc(sub) : ''}</small>` : sub ? `<small>${esc(sub)}</small>` : ''}</span>${itemBtn(d, u.it, u.i)}</div>`];
}

function dayPanel(d) {
  const today = startOfDay(Date.now());
  const title = d.isToday ? t('todayCap') : d.ts === addDays(today, 1) ? t('tomorrowCap') : fmtDateLong(d.ts);
  const rows = d.items.flatMap((u) => unitRows(d, u));
  d.extra.forEach((s) => {
    rows.push(`<button class="pdp-row done" data-a="openSession" data-id="${s.id}">${icon(isCardio(s) ? sportOf(s) : 'dumbbell')}<span class="lr-main"><span>${esc(s.name)}</span><small>${d.items.length ? t('planExtra') : t('planDone')}</small></span>${icon('check', 'sm pdp-ok')}</button>`);
  });
  if (!rows.length) rows.push(`<div class="pdp-row rest">${icon('moon')}<span class="lr-main"><span>${t('planRestDay')}</span></span>${d.past ? '' : `<button class="btn small secondary" data-a="planEditDay" data-ts="${d.ts}">${icon('plus', 'sm')}<span>${t('add')}</span></button>`}</div>`);
  // Optionele onderdelen die vervallen zijn (al vaak genoeg gedaan, of de dag is voorbij)
  d.skipped.forEach((u) => {
    const { g, why } = u;
    const txt = why === 'past' ? t('planOptSkipped')
      : g.n === 1 ? t('planOptDoneOn', { day: wdName(g.hits[0]) }) : t('planOptReached', { n: g.n, per: perText(g) });
    rows.push(`<div class="pdp-row skip">${icon(unitIcon(u))}<span class="lr-main"><span>${esc(unitText(u))}</span><small>${esc(txt)}</small></span></div>`);
  });
  return `<div class="pdp">
    <div class="pdp-head"><b class="cap-first">${esc(title)}</b>${d.custom ? `<span class="pdp-tag">${t('planCustom')}</span>` : onceFor(d.ts) ? `<span class="pdp-tag once">${t('planOnceTag')}</span>` : ''}<button class="icon-btn" data-a="planDayMenu" data-ts="${d.ts}" aria-label="${t('more')}">${icon('more')}</button></div>
    ${rows.join('')}
  </div>`;
}

export function planStrip() {
  if (!hasPlanning() && !wkOff) {
    return `<button class="card plan-cta" data-a="go" data-to="plan"><span class="plan-cta-ic">${icon('calendar')}</span><span class="lr-main"><b>${t('planCta')}</b><small>${t('planCtaSub')}</small></span>${icon('chevR', 'sm muted')}</button>`;
  }
  const ws = weekStart(addDays(weekStart(Date.now()), 7 * wkOff + 1));
  const days = weekDays(ws).map((ts) => dayInfo(ts));
  const today = startOfDay(Date.now());
  if (sel == null || !days.some((d) => d.ts === sel)) sel = days.some((d) => d.ts === today) ? today : days[0].ts;
  // Een eenmalige week in deze week? Dan staat die bovenaan, anders de vaste routine
  const once = onceFor(ws);
  const r = once || activeRoutine();
  const wd = t('weekdaysShort').split(',');
  return `<div class="card plan-card">
    <div class="plan-head">
      <div class="week-nav"><button class="icon-btn" data-a="planWeek" data-d="-1" aria-label="${t('lastWeek')}">${icon('chevL', 'sm')}</button><span>${esc(weekLabel(ws))}</span><button class="icon-btn" data-a="planWeek" data-d="1" aria-label="${t('nextWeek')}">${icon('chevR', 'sm')}</button></div>
      <button class="plan-rt${once ? ' once' : ''}" data-a="go" data-to="${once ? 'routine/' + once.id : 'plan'}">${icon('calendar', 'xs')}<span>${esc(r ? r.name : t('planNoRoutine'))}</span>${icon('chevR', 'xs')}</button>
    </div>
    <div class="plan-strip">${days.map((d, i) => dayCell(d, wd[i])).join('')}</div>
    ${dayPanel(days.find((d) => d.ts === sel) || days[0])}
  </div>`;
}

A.planWeek = (el) => {
  wkOff = Math.max(-8, Math.min(8, wkOff + +el.dataset.d));
  sel = null;
  render();
};
A.planSel = (el) => { sel = +el.dataset.ts; render(); };
A.planStart = (el) => {
  const tpl = S.templates.find((x) => x.id === el.dataset.id);
  if (tpl) beginWorkout(tpl);
};
A.planLog = (el) => go(`cardio/new/${el.dataset.s}/${el.dataset.k}/${el.dataset.i}`);

A.planDayMenu = async (el) => {
  const ts = +el.dataset.ts;
  const d = dayInfo(ts);
  const r = routineOn(ts);
  const opts = [{ label: t('planEditDay'), value: 'edit', icon: 'note', sub: t('planEditSub') }];
  if (!d.past && d.items.length) opts.push({ label: t('planMoveTomorrow'), value: 'move', icon: 'chevR' });
  if (!d.past) opts.push({ label: t('planSwap'), value: 'swap', icon: 'swap' });
  if (d.custom) opts.push({ label: r ? t('planReset') : t('planClearDay'), value: 'reset', icon: 'refresh' });
  if (r) opts.push({ label: t('planEditRoutine'), value: 'routine', icon: 'calendar', sub: r.name });
  const v = await actionSheet({ title: fmtDateLong(ts), options: opts });
  if (v === 'edit') editDay(ts);
  else if (v === 'move') {
    const to = addDays(ts, 1);
    await moveDay(ts, to);
    sel = startOfDay(to);
    if (startOfDay(to) >= addDays(weekStart(addDays(weekStart(Date.now()), 7 * wkOff + 1)), 7)) wkOff++;
    render();
    toast(t('planMoved'), 'check');
  } else if (v === 'swap') swapPick(ts);
  else if (v === 'reset') { await resetDay(ts); render(); } else if (v === 'routine') go('routine/' + r.id);
};

async function swapPick(ts) {
  const ws = weekStart(ts);
  const wd = t('weekdaysLong').split(',');
  const today = startOfDay(Date.now());
  const opts = weekDays(ws).map((x, i) => ({ x, i })).filter(({ x }) => startOfDay(x) !== startOfDay(ts) && startOfDay(x) >= today).map(({ x, i }) => {
    const items = planFor(x).items;
    return { label: wd[i], value: startOfDay(x), icon: items.length ? (isOrDay(items) ? 'split' : itemIcon(items[0])) : 'moon', sub: items.length ? planText(items) : t('rest') };
  });
  if (!opts.length) return;
  const v = await actionSheet({ title: t('planSwapTitle'), sub: planText(planFor(ts).items) || t('rest'), options: opts });
  if (v == null) return;
  await swapDays(ts, v);
  sel = v;
  render();
  toast(t('planSwapped'), 'check');
}

// ---------- Alles doen of één kiezen ----------
// Een dag met twee of meer items met or: true is een keuze ("Chest of Back of Hardlopen").
const isOrDay = (items) => items.filter((it) => it.or).length > 1;
const without = (it, k) => { const o = { ...it }; delete o[k]; return o; };
// Alle items van een dag op "één kiezen" of "alles doen" zetten. "Rust mag ook" geldt dan voor de hele keuze.
function setAndOr(items, m) {
  if (m !== 'or') return items.map((it) => without(it, 'or'));
  const opt = items.some((it) => it.opt);
  return items.map((it) => (opt ? { ...it, or: true, opt: true } : without({ ...it, or: true }, 'opt')));
}
// Na weghalen: een keuze met nog maar één optie is gewoon een los item
const tidy = (items) => (items.filter((it) => it.or).length === 1 ? items.map((it) => without(it, 'or')) : items);
// Iets toevoegen aan een keuzedag: het doet mee in de keuze
function joinDay(items, it) {
  if (isOrDay(items)) {
    it.or = true;
    if (items.some((x) => x.or && x.opt)) it.opt = true;
  }
  return [...items, it];
}
const andOrSeg = (a, attrs, or) => `<div class="seg andor">${[['and', t('planAndAll')], ['or', t('planAndOne')]].map(([m, l]) => `<button class="${(m === 'or') === or ? 'on' : ''}" data-a="${a}" ${attrs} data-m="${m}">${l}</button>`).join('')}</div>`;

// ---------- Eén dag aanpassen (sheet) ----------
let edTs = null;
function dayEditHTML() {
  const { items } = planFor(edTs);
  const or = isOrDay(items);
  // Optioneel (1.24.0): per onderdeel "Optioneel" (= "of rust"); bij een keuze geldt "Rust mag ook" voor de hele keuze
  const optBtn = (it, i) => `<button class="pe-opt${it.opt ? ' on' : ''}" data-a="peOpt" data-i="${i}" aria-pressed="${!!it.opt}">${t('peOpt')}</button>`;
  const orRest = or && items.some((x) => x.or && x.opt);
  return `<div class="as-title cap-first">${esc(fmtDateLong(edTs))}<small>${t('planEditSub')}</small></div>
    ${items.length > 1 ? andOrSeg('peMode', '', or) : ''}
    <div class="pe-list">${items.length ? items.map((it, i) => `<div class="pe-row${it.opt && !or ? ' opt' : ''}">${icon(itemIcon(it))}<span class="lr-main"><span>${esc(or ? itemName(it) : planLabel(it))}</span>${it.t === 'cardio' && it.label ? `<small>${esc(sportName(it.sport))}</small>` : ''}</span>${or ? '' : optBtn(it, i)}<button class="icon-btn" data-a="peDel" data-i="${i}" aria-label="${t('delete')}">${icon('x', 'sm')}</button></div>`).join('')
      : `<div class="pe-row rest">${icon('moon')}<span class="lr-main"><span>${t('planRestDay')}</span></span></div>`}</div>
    ${or ? `<button class="pe-rest" data-a="peOpt" data-i="-1" aria-pressed="${orRest}">${icon('moon', 'sm')}<span class="lr-main">${t('planChoiceRestOn')}</span><span class="switch ${orRest ? 'on' : ''}"></span></button>
      <p class="hint pe-hint">${esc(t(orRest ? 'planPickOneOpt' : 'planPickOne') + ': ' + planText(items))}</p>` : ''}
    ${!or && items.some((x) => x.opt) ? `<p class="hint pe-hint">${t('peOptHint')}</p>` : ''}
    <div class="pick-btns"><button class="btn secondary" data-a="peAdd">${icon('plus', 'sm')}<span>${t('add')}</span></button><button class="btn primary" data-a="closeSheet">${t('done')}</button></div>`;
}
function editDay(ts) {
  edTs = startOfDay(ts);
  openSheet(dayEditHTML(), { cls: 'as plan-edit', onClose: () => { edTs = null; render(); } });
}
A.planEditDay = (el) => editDay(+el.dataset.ts);
A.peDel = async (el) => {
  if (edTs == null) return;
  const items = planFor(edTs).items.slice();
  items.splice(+el.dataset.i, 1);
  await setDay(edTs, tidy(items));
  updateSheet(dayEditHTML());
};
A.peAdd = async () => {
  if (edTs == null) return;
  const ts = edTs;
  const it = await pickPlanItem();
  if (!it || edTs !== ts) return;
  await setDay(ts, joinDay(planFor(ts).items, it));
  updateSheet(dayEditHTML());
};
A.peMode = async (el) => {
  if (edTs == null) return;
  await setDay(edTs, setAndOr(planFor(edTs).items, el.dataset.m));
  updateSheet(dayEditHTML());
};
A.peOpt = async (el) => {
  if (edTs == null) return;
  const i = +el.dataset.i;
  let items = planFor(edTs).items.map((x) => ({ ...x }));
  if (i < 0) {
    const on = !items.some((x) => x.or && x.opt);
    items = items.map((x) => (!x.or ? x : on ? { ...x, opt: true } : without(x, 'opt')));
  } else if (items[i]) {
    if (items[i].opt) delete items[i].opt; else items[i].opt = true;
  }
  await setDay(edTs, items);
  updateSheet(dayEditHTML());
};

// ---------- Routines ----------
function routineSummary(r) {
  const wd = t('weekdaysShort').split(',');
  const parts = r.days.map((items, i) => {
    const ok = items.filter((it) => it.t !== 'tpl' || itemTpl(it));
    const lbl = r.mode === 'cycle' ? String(i + 1) : wd[i];
    return ok.length ? `${lbl} ${planText(ok, ' + ')}` : r.mode === 'cycle' ? `${lbl} ${t('rest').toLowerCase()}` : '';
  }).filter(Boolean);
  const head = r.mode === 'cycle' ? t('planCycleOf', { n: r.days.length }) : isOnce(r) ? rangeText(keyTs(r.week)) : t('planModeWeek');
  return parts.length ? `${head} · ${parts.join(' · ')}` : `${head} · ${t('planEmpty')}`;
}

registerView('plan', () => {
  const r = activeRoutine();
  const reg = S.routines.filter((x) => !isOnce(x));
  const today = dayKey(Date.now());
  const thisWs = dayKey(weekStart(Date.now()));
  // Eenmalige weken: komende eerst (op datum), afgelopen daarna (nieuwste eerst)
  const once = S.routines.filter(isOnce).sort((a, b) => {
    const pa = dayKey(addDays(keyTs(a.week), 6)) < today;
    const pb = dayKey(addDays(keyTs(b.week), 6)) < today;
    return pa !== pb ? (pa ? 1 : -1) : pa ? b.week.localeCompare(a.week) : a.week.localeCompare(b.week);
  });
  const onceTag = (x) => (x.week === thisWs ? `<span class="rt-on">${t('thisWeek')}</span>`
    : dayKey(addDays(keyTs(x.week), 6)) < today ? `<span class="rt-past">${t('planOncePast')}</span>` : '');
  const row = (x, tag) => `<button class="list-row" data-a="go" data-to="routine/${x.id}">${icon('calendar')}<span class="lr-main"><span class="lr-title">${esc(x.name)}</span><small class="rt-sum">${esc(routineSummary(x))}</small></span>${tag}${icon('chevR', 'sm muted')}</button>`;
  return `${navBar({ title: t('planTitle'), backTo: 'home' })}
    <p class="hint">${t('planIntro')}</p>
    ${reg.length ? `<div class="list-card">${reg.map((x) => row(x, x.on ? `<span class="rt-on">${t('planActive')}</span>` : '')).join('')}</div>` : ''}
    ${once.length ? `<div class="section-head"><h2>${t('planOnceHead')}</h2></div><div class="list-card">${once.map((x) => row(x, onceTag(x))).join('')}</div>` : ''}
    <button class="btn btn-block secondary" data-a="rtNew">${icon('plus')}<span>${t('planNewPlan')}</span></button>
    ${r ? `<p class="center"><button class="link small" data-a="rtOff">${t('planStopRoutine')}</button></p>` : ''}`;
}, { tab: 'home' });

// Een week kiezen: deze week en de 9 weken erna. skipId = de eenmalige week die je verplaatst of kopieert.
function pickWeek(title, skipId = null) {
  const ws0 = weekStart(Date.now());
  const options = Array.from({ length: 10 }, (_, i) => addDays(ws0, 7 * i)).map((ws, i) => {
    const ex = onceOf(dayKey(ws));
    const lbl = i === 0 ? t('thisWeek') : i === 1 ? t('nextWeek') : t('weekN', { n: isoWeek(ws) });
    return { label: lbl, value: ws, icon: 'calendar', sub: rangeText(ws) + (ex && ex.id !== skipId ? ' · ' + ex.name : ''), checked: !!ex && ex.id === skipId };
  });
  return actionSheet({ title, options });
}

A.rtNew = async () => {
  const kind = await actionSheet({
    title: t('planNewWhichQ'),
    options: [
      { label: t('planKindRepeat'), value: 'repeat', icon: 'refresh', sub: t('planKindRepeatSub') },
      { label: t('planKindOnce'), value: 'once', icon: 'calendar', sub: t('planKindOnceSub') },
    ],
  });
  if (kind === 'repeat') {
    const names = new Set(S.routines.map((x) => x.name));
    let name = t('routineDefName');
    for (let n = 2; names.has(name); n++) name = `${t('routineDefName')} ${n}`;
    const r = newRoutine(name);
    go('routine/' + r.id);
  } else if (kind === 'once') {
    const ws = await pickWeek(t('planPickWeek'));
    if (ws == null) return;
    const ex = onceOf(dayKey(ws));
    if (ex) { go('routine/' + ex.id); return; } // die week heeft er al een: open die
    const r = newOnce(ws, t('onceDefName', { date: shortDate(ws) }));
    if (r) go('routine/' + r.id);
  }
};
A.rtOff = async () => {
  await setActive(null);
  render();
  toast(t('planRoutineOff'));
};

registerView('routine', (id) => {
  const r = routineById(id);
  if (!r) return notFound();
  const wdLong = t('weekdaysLong').split(',');
  const now = Date.now();
  const once = isOnce(r);
  const w0 = once ? keyTs(r.week) : 0;
  const todayIdx = r.mode === 'cycle' ? cycleDay(r, now)
    : once ? (onceFor(now) === r ? (new Date(now).getDay() + 6) % 7 : -1) : (new Date(now).getDay() + 6) % 7;
  const rows = r.days.map((items, i) => {
    const lbl = r.mode === 'cycle' ? t('planDayN', { n: i + 1 }) : wdLong[i];
    const date = once ? `<em>${esc(shortDate(addDays(w0, i)))}</em>` : '';
    const shown = items.map((it, j) => ({ it, j })).filter(({ it }) => it.t !== 'tpl' || itemTpl(it));
    const or = isOrDay(shown.map((x) => x.it));
    const chip = ({ it, j }) => `<button class="rt-chip ${it.t}${it.opt ? ' opt' : ''}" data-a="rtChip" data-id="${r.id}" data-i="${i}" data-j="${j}">${icon(itemIcon(it), 'xs')}<span>${esc(itemName(it))}</span>${it.opt && !or ? `<small>${t('planOrRestShort')}</small>` : ''}</button>`;
    const sep = `<span class="rt-of">${t('planOr')}</span>`;
    // Keuzedag: chips met "of" ertussen (en "of rust" als rust ook mag)
    const chips = or
      ? shown.map(chip).join(sep) + (shown.some((x) => x.it.opt) ? `${sep}<span class="rt-of">${t('rest').toLowerCase()}</span>` : '')
      : shown.map(chip).join('');
    return `<div class="rt-day${i === todayIdx ? ' today' : ''}"><div class="rt-dl"><span class="cap-first">${esc(lbl)}</span>${date}${i === todayIdx ? `<small>${t('today')}</small>` : ''}</div>
      <div class="rt-items">${shown.length ? chips : `<span class="rt-rest">${icon('moon', 'xs')} ${t('rest')}</span>`}${shown.length > 1 ? `<div class="rt-andor-w">${andOrSeg('rtAndOr', `data-id="${r.id}" data-i="${i}"`, or)}</div>` : ''}</div>
      <button class="icon-btn accent rt-add" data-a="rtAdd" data-id="${r.id}" data-i="${i}" aria-label="${t('add')}">${icon('plus', 'sm')}</button></div>`;
  });
  // Optionele trainingen: hoe vaak per week (of per ronde)
  const wdShort = t('weekdaysShort').split(',');
  const dayLbl = (i) => (r.mode === 'cycle' ? t('planDayN', { n: i + 1 }) : wdShort[i]);
  const groups = routineOptGroups(r);
  const goals = groups.length ? `<div class="section-head"><h2>${t('planOptGoals')}</h2></div>
    <div class="list-card rt-goals">${groups.map((g) => `<div class="rt-goal">${icon(unitIcon(g.u))}<span class="lr-main"><span>${esc(groupText(g.u))}</span><small>${esc(t('planOrRestShort') + ' · ' + g.days.map(dayLbl).join(', '))}</small></span>
      <div class="rt-step"><button class="icon-btn" data-a="rtOptN" data-id="${r.id}" data-k="${esc(g.key)}" data-d="-1" ${g.n <= 1 ? 'disabled' : ''} aria-label="−1">${icon('minus', 'sm')}</button><b>${t(r.mode === 'cycle' ? 'planOptPerCycle' : 'planOptPerWeek', { n: g.n })}</b><button class="icon-btn" data-a="rtOptN" data-id="${r.id}" data-k="${esc(g.key)}" data-d="1" ${g.n >= g.days.length ? 'disabled' : ''} aria-label="+1">${icon('plus', 'sm')}</button></div></div>`).join('')}</div>
    <p class="hint">${t('planOptHint')}</p>` : '';
  const base = activeRoutine();
  const head = once
    ? `<label class="toggle-row"><span>${t('planOnceWeek')}<small>${esc(rangeText(w0))}</small></span><input type="date" data-ch="rtWeek" data-id="${r.id}" value="${esc(r.week)}"></label>
      <p class="hint rt-hint">${esc(t(base ? 'planOnceHint' : 'planOnceHintNo', { range: rangeText(w0), name: base ? base.name : '' }))}</p>`
    : `<div class="seg">${[['week', t('planModeWeek')], ['cycle', t('planModeCycle')]].map(([m, l]) => `<button class="${r.mode === m ? 'on' : ''}" data-a="rtMode" data-id="${r.id}" data-m="${m}">${l}</button>`).join('')}</div>
      <p class="hint rt-hint">${r.mode === 'week' ? t('planModeWeekHint') : t('planModeCycleHint')}</p>
      ${r.mode === 'cycle' ? `<label class="toggle-row"><span>${t('planCycleStart')}<small>${t('planCycleStartSub')}</small></span><input type="date" data-ch="rtStart" data-id="${r.id}" value="${esc(r.start || dayKey(now))}"></label>` : ''}`;
  return `${navBar({ title: r.name, backTo: 'plan', right: `<button class="icon-btn" data-a="rtMenu" data-id="${r.id}" aria-label="${t('more')}">${icon('more')}</button>` })}
    <div class="card">
      <label class="field rt-name"><span>${t('name')}</span><input data-in="rtName" data-id="${r.id}" value="${esc(r.name)}" maxlength="40" autocomplete="off"></label>
      ${head}
    </div>
    ${once ? '' : `<div class="list-card"><button class="list-row" data-a="rtToggle" data-id="${r.id}">${icon('check')}<span class="lr-main">${t('planUseRoutine')}<small>${r.on ? t('planUseOn') : t('planUseOff')}</small></span><span class="switch ${r.on ? 'on' : ''}"></span></button></div>`}
    <div class="list-card rt-days">${rows.join('')}</div>
    ${r.mode === 'cycle' ? `<div class="rt-len"><button class="btn small secondary" data-a="rtLen" data-id="${r.id}" data-d="-1" ${r.days.length <= 2 ? 'disabled' : ''}>${icon('minus', 'sm')}<span>${t('planDayLess')}</span></button><button class="btn small secondary" data-a="rtLen" data-id="${r.id}" data-d="1" ${r.days.length >= 14 ? 'disabled' : ''}>${icon('plus', 'sm')}<span>${t('planDayMore')}</span></button></div>` : ''}
    <p class="hint">${t('planRoutineHint')}</p>
    ${goals}`;
}, { tab: 'home' });

const rt = (el) => routineById(el.dataset.id);
const saveRoutines = debounce(() => persist('routines'), 500);

IN.rtName = (el) => {
  const r = rt(el);
  if (!r) return;
  r.name = el.value.slice(0, 40) || t('routineDefName');
  const nt = document.querySelector('.nav-title');
  if (nt) nt.textContent = r.name;
  saveRoutines();
};
A.rtMode = (el) => {
  const r = rt(el);
  if (!r) return;
  setMode(r, el.dataset.m);
  persist('routines');
  render();
};
CH.rtStart = (el) => {
  const r = rt(el);
  if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(el.value)) return;
  r.start = el.value;
  persist('routines');
  render();
};
// Eenmalige week naar een andere week (elke datum in die week mag)
CH.rtWeek = (el) => {
  const r = rt(el);
  if (!r || !isOnce(r) || !/^\d{4}-\d{2}-\d{2}$/.test(el.value)) return;
  if (!moveOnce(r, keyTs(el.value))) toast(t('planOnceExists'), 'warn');
  render();
};
A.rtToggle = async (el) => {
  const r = rt(el);
  if (!r) return;
  const on = !r.on;
  await setActive(on ? r.id : null);
  render();
  toast(on ? t('planRoutineOn', { name: r.name }) : t('planRoutineOff'), on ? 'check' : '');
};
A.rtLen = (el) => {
  const r = rt(el);
  if (!r) return;
  setCycleLen(r, r.days.length + +el.dataset.d);
  persist('routines');
  render();
};
A.rtAdd = async (el) => {
  const r = rt(el);
  if (!r) return;
  const i = +el.dataset.i;
  const it = await pickPlanItem();
  if (!it || !r.days[i]) return;
  r.days[i] = joinDay(r.days[i], it);
  persist('routines');
  render();
};
A.rtAndOr = (el) => {
  const r = rt(el);
  const i = +el.dataset.i;
  if (!r || !r.days[i]) return;
  r.days[i] = setAndOr(r.days[i], el.dataset.m);
  persist('routines');
  render();
};
A.rtChip = async (el) => {
  const r = rt(el);
  if (!r) return;
  const i = +el.dataset.i;
  const j = +el.dataset.j;
  const it = r.days[i] && r.days[i][j];
  if (!it) return;
  // Op een keuzedag geldt "rust mag ook" voor de hele keuze
  const or = it.or && isOrDay(r.days[i]);
  const choice = or ? dayUnits(r.days[i]).find((u) => u.choice) : null;
  const opts = [or
    ? (it.opt
      ? { label: t('planChoiceRestOff'), value: 'opt', icon: 'check', sub: t('planChoiceRestOffSub') }
      : { label: t('planChoiceRestOn'), value: 'opt', icon: 'moon', sub: t('planChoiceRestOnSub', { text: unitText({ ...choice, opt: true }) }) })
    : it.opt
      ? { label: t('planMakeFixed'), value: 'opt', icon: 'check', sub: t('planMakeFixedSub') }
      : { label: t('planMakeOpt'), value: 'opt', icon: 'moon', sub: t('planMakeOptSub') }];
  if (it.t === 'tpl') opts.push({ label: t('planOpenWorkout'), value: 'open', icon: 'dumbbell' });
  else opts.push({ label: t('planGoalEdit'), value: 'goal', icon: 'note', sub: it.label || '' });
  opts.push({ label: t('planRemoveItem'), value: 'del', icon: 'trash', danger: true });
  const v = await actionSheet({ title: or ? itemName(it) : planLabel(it), options: opts });
  if (v === 'opt') {
    const on = !it.opt;
    const name = or ? unitText({ ...choice, opt: false }) : itemName(it);
    if (or) r.days[i] = r.days[i].map((x) => (!x.or ? x : on ? { ...x, opt: true } : without(x, 'opt')));
    else if (on) it.opt = true;
    else delete it.opt;
    persist('routines');
    render();
    toast(on ? t('planOptOn', { name }) : t('planOptOff', { name }), 'check');
  } else if (v === 'open') go('tpl/' + it.id);
  else if (v === 'goal') {
    const label = await promptText({ title: sportName(it.sport), text: t('planGoalText'), value: it.label || '', placeholder: t('planGoalPh_' + it.sport), ok: t('save') });
    if (label === null) return;
    if (label) it.label = label.slice(0, 40); else delete it.label;
    persist('routines');
    render();
  } else if (v === 'del') {
    r.days[i].splice(j, 1);
    r.days[i] = tidy(r.days[i]);
    persist('routines');
    render();
  }
};
A.rtOptN = (el) => {
  const r = rt(el);
  if (!r) return;
  const g = routineOptGroups(r).find((x) => x.key === el.dataset.k);
  if (!g) return;
  setOptTarget(r, g.key, Math.max(1, Math.min(g.days.length, g.n + +el.dataset.d)));
  persist('routines');
  render();
};
A.rtMenu = async (el) => {
  const r = rt(el);
  if (!r) return;
  const v = await actionSheet({
    title: r.name,
    options: [
      isOnce(r) ? { label: t('planOnceCopy'), value: 'copy', icon: 'copy', sub: t('planOnceCopySub') } : { label: t('duplicate'), value: 'dup', icon: 'copy' },
      { label: t('delete'), value: 'del', icon: 'trash', danger: true },
    ],
  });
  if (v === 'copy') {
    const ws = await pickWeek(t('planPickWeek'), r.id);
    if (ws == null) return;
    if (onceOf(dayKey(ws))) { toast(t('planOnceExists'), 'warn'); return; }
    const c = newOnce(ws, r.name, r.days);
    if (!c) return;
    if (r.optN) { c.optN = { ...r.optN }; persist('routines'); }
    go('routine/' + c.id, true);
  } else if (v === 'dup') {
    const c = newRoutine(`${r.name} (2)`);
    c.mode = r.mode;
    c.start = r.start;
    c.days = JSON.parse(JSON.stringify(r.days));
    if (r.optN) c.optN = { ...r.optN };
    persist('routines');
    go('routine/' + c.id, true);
  } else if (v === 'del') {
    const ok = await confirmDialog({ title: t(isOnce(r) ? 'deleteOnceQ' : 'deleteRoutineQ'), text: r.name, ok: t('delete'), danger: true });
    if (!ok) return;
    await deleteRoutine(r.id);
    go('plan', true);
  }
};
