// Actieve workout: sets loggen, vorige keer, wisselen, rusttimer, afronden.
import { S, persist, putSession, saveActiveSoon, flushActive } from '../store.js';
import { A, IN, registerView, render, go, route } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, uid, fmtNum, fmtSet, parseNum, parseMin, fmtDur, fmtRest, fmtDate, relDay } from '../util.js';
import {
  exById, exName, gymName, getMeta, restFor, stepFor, lastFor, records, effKg, e1rm, isWork,
  setLabel, resolveEx, snapshotMeta, SET_TYPES, stationsOf, stationName, lastStation, gymById, itemStation,
  eqOf, defEquip, matchItem, itemCable, lastEquip, exNote, setExNote, itemVol, bestSessionVol,
  isCardioEx, cardioItem, blockKeys, fitSets, cardioSum, cardioTxt,
} from '../logic.js';
import { actionSheet, choose, confirmDialog, promptText, toast } from '../ui.js';
import { openPicker, openMetaEditor, pickGym, pickRest, metaChips, pickEquip, equipLabel, nSetsTxt } from './shared.js';
import { showSummary, prText, volText } from './summary.js';
import { exThumb } from '../visual.js';
import { syncTimers } from '../push.js';
import * as cloud from '../cloud.js';
import * as fr from '../friends.js';
import { pickFriends } from './social.js';
import { absorbGarmin } from '../garmin.js';
import { endLive, tidyIds } from '../live.js';

const W = () => S.active;

// ---------- Workout starten ----------
// Cardio (1.35.0): wat er in een blok staat, gevuld met het blok van de vorige keer
const blockVals = (exId, p) => Object.fromEntries(blockKeys(exId).map((k) => [k, p && p[k] != null ? p[k] : null]));
const newBlock = (exId, p) => ({ id: uid(), type: 'c', kg: null, reps: null, plus: 0, target: null, done: false, note: '', ...blockVals(exId, p) });
// Wisselen van oefening: evenveel sets, behalve tussen kracht en cardio
const fitsEx = (exId, list) => !!(list && list.length) && list.some((s) => s.type === 'c') === isCardioEx(exId);
const setsFor = (exId, cur, ps, ti) => (fitsEx(exId, cur)
  ? cur.map((s) => ({ type: s.type, target: s.target }))
  : ti && fitsEx(exId, ti.sets) ? ti.sets // terug naar de soort oefening uit het schema
    : ps.length ? ps.map((s) => ({ type: s.type })) : [{ type: 'n' }, { type: 'n' }]);

function fillSets(exId, base, ps) {
  return fitSets(exId, base).map((b, i) => {
    const p = ps[i];
    if (b.type === 'c') return newBlock(exId, p);
    const target = b.reps != null ? b.reps : (b.target != null ? b.target : null);
    return {
      id: uid(),
      type: b.type || 'n',
      kg: p && p.kg != null ? p.kg : null,
      reps: p && p.reps != null ? p.reps : target,
      plus: p ? p.plus || 0 : 0,
      target,
      done: false,
      note: '',
    };
  });
}

const gymKey = (g) => g || '-';
// Materiaal en kabelstation van een item (bepalen welke "vorige keer" en welke records tellen)
const eqIt = (it) => eqOf(it.exerciseId, it);
const stIt = (it) => (itemCable(it) ? it.station : null);
const sameKind = (x, it) => matchItem(x, it.exerciseId, stIt(it), eqIt(it));
function prevOf(it, w, all) {
  return lastFor(it.exerciseId, w.gymId, !all, w.id, all ? null : stIt(it), eqIt(it));
}
// Materiaal bij het starten: wat het schema voor deze gym onthield, anders wat je hier de vorige keer koos
function startEquip(exId, gymId, ti) {
  const k = gymKey(gymId);
  if (ti && ti.equips && Object.prototype.hasOwnProperty.call(ti.equips, k)) return ti.equips[k] || null;
  return lastEquip(exId, gymId);
}
// Kabelstation bij het starten: het station dat je hier de vorige keer gebruikte
const startStation = (exId, gymId, equip) => (eqOf(exId, { equip }) === 'cable' ? lastStation(exId, gymId) : null);

export function makeItem(exId, gymId, tplSets, ti) {
  const equip = startEquip(exId, gymId, ti);
  const station = startStation(exId, gymId, equip);
  const prev = lastFor(exId, gymId, true, undefined, station, eqOf(exId, { equip }));
  const ps = prev ? prev.item.sets : [];
  // Het schema telt, behalve als hier een andere soort oefening staat (cardio als alternatief in deze gym)
  const base = fitsEx(exId, tplSets) ? tplSets : setsFor(exId, [], ps);
  return {
    id: ti ? ti.id : uid(),
    exerciseId: exId,
    origExId: exId,
    tplItemId: ti ? ti.id : null,
    supersetId: ti ? ti.supersetId || null : null,
    equip,
    station,
    note: '',
    sets: fillSets(exId, base, ps),
  };
}

// Meegedaan met een workout van het horloge: cardio uit het schema kent het horloge niet, dus die komt er hier bij
export function addCardio(w) {
  const tpl = S.templates.find((x) => x.id === w.templateId);
  if (!tpl) return;
  tpl.items.forEach((ti, n) => {
    const exId = resolveEx(tpl, ti, w.gymId);
    if (!isCardioEx(exId) || w.items.some((it) => it.tplItemId === ti.id)) return;
    const before = tpl.items.slice(0, n).map((x) => x.id);
    let at = 0;
    w.items.forEach((it, i) => { if (before.includes(it.tplItemId)) at = i + 1; });
    w.items.splice(at, 0, makeItem(exId, w.gymId, ti.sets, ti));
  });
}

// Niet-afgevinkte sets opnieuw invullen met de vorige keer (bijv. na wisselen van kabelstation of materiaal)
function refill(it) {
  const w = W();
  const prev = prevOf(it, w, false);
  const ps = prev ? prev.item.sets : [];
  it.sets = it.sets.map((s, i) => {
    if (s.done || s.type === 'c') return s;
    const p = ps[i];
    return { ...s, kg: p && p.kg != null ? p.kg : null, reps: p && p.reps != null ? p.reps : (s.target != null ? s.target : null), plus: p ? p.plus || 0 : 0 };
  });
}

// apart: niet samen met het horloge (daar loopt een andere training)
export function startWorkout(tpl, { apart = false } = {}) {
  const gymId = S.settings.gymId;
  const items = tpl ? tidyIds(tpl.items.map((ti) => makeItem(resolveEx(tpl, ti, gymId), gymId, ti.sets, ti))) : [];
  if (S.active) endLive(S.active, { gone: true });
  S.active = {
    id: uid(),
    templateId: tpl ? tpl.id : null,
    name: tpl ? tpl.name : t('emptyWorkoutName'),
    gymId,
    start: Date.now(),
    items,
    prevAll: {},
    rest: null,
    ...(apart ? { lv: { off: 1 } } : {}),
  };
  persist('active');
  syncTimers(true);
  go('workout');
}

// ---------- Weergave ----------
function ssLetters(items) {
  const m = {};
  let n = 0;
  items.forEach((it) => { if (it.supersetId && !m[it.supersetId]) m[it.supersetId] = String.fromCharCode(65 + n++); });
  return m;
}

function progressText() {
  const w = W();
  let done = 0; let all = 0;
  w.items.forEach((it) => it.sets.forEach((s) => { all++; if (s.done) done++; }));
  return t(w.items.some(cardioItem) ? 'doneProgress' : 'setsProgress', { done, all });
}

// Invoervakken van een cardioblok: tijd, snelheid en helling, of tijd en stand
const blockTxt = (k, v) => (v == null ? '' : fmtNum(k === 'sec' ? v / 60 : v));
function blockCells(it, s, i, p) {
  return blockKeys(it.exerciseId).map((k) => `<input class="in" data-in="woBlock" data-k="${k}" data-item="${it.id}" data-i="${i}" inputmode="decimal" value="${blockTxt(k, s[k])}" placeholder="${(p && blockTxt(k, p[k])) || '–'}" aria-label="${esc(t('bk_' + k))}" autocomplete="off">`).join('');
}
// Onder de blokken: samen, of bij één blok alleen de afstand (de tijd staat er dan al)
function blockSum(it) {
  const r = cardioSum(it);
  if (it.sets.length > 1) return r.sec ? esc(t('blockTotal', { v: cardioTxt(r) })) : '';
  const km = fmtNum(Math.round(r.km * 10) / 10);
  return r.km >= 0.05 ? `${km} km` : '';
}

function rowHTML(it, s, i, p, showPlus) {
  const prevTxt = p ? fmtSet(p) : '—';
  return `<div class="swipe"><button class="swipe-del" data-a="swipeDel" data-item="${it.id}" data-i="${i}" aria-label="${t('deleteSet')}">${icon('trash')}<span>${t('delete')}</span></button>
  <div class="set-row ${s.done ? 'done' : ''}" data-row="${it.id}:${i}">
    <button class="set-type t-${s.type}" data-a="setMenu" data-item="${it.id}" data-i="${i}">${setLabel(it.sets, i)}</button>
    ${s.type === 'c' ? blockCells(it, s, i, p) : `<button class="prev" data-a="copyPrev" data-item="${it.id}" data-i="${i}" ${p ? '' : 'disabled'}>${esc(prevTxt)}</button>
    <div class="kg-cell"><input class="in" data-in="woKg" data-item="${it.id}" data-i="${i}" inputmode="decimal" value="${fmtNum(s.kg)}" placeholder="${p && p.kg != null ? fmtNum(p.kg) : '–'}" autocomplete="off">${showPlus ? `<button class="plus-btn ${s.plus ? 'on' : ''}" data-a="cyclePlus" data-item="${it.id}" data-i="${i}" aria-label="+">${s.plus ? '+'.repeat(s.plus) : '+'}</button>` : ''}</div>
    <input class="in" data-in="woReps" data-item="${it.id}" data-i="${i}" inputmode="numeric" pattern="[0-9]*" value="${s.reps != null ? s.reps : ''}" placeholder="${p && p.reps != null ? p.reps : '–'}" autocomplete="off">`}
    <button class="chk ${s.pr ? 'pr' : ''}" data-a="toggleDone" data-item="${it.id}" data-i="${i}" aria-label="${t('done')}">${s.pr ? icon('trophy') : icon('check')}</button>
  </div></div>${s.note
    ? `<div class="set-note">${icon('note', 'xs')} ${esc(s.note)}</div>`
    : p && p.note ? `<div class="set-note prev">${icon('note', 'xs')} <span>${t('lastTime')}:</span> ${esc(p.note)}</div>` : ''}`;
}

function cardHTML(it, ss) {
  const w = W();
  const eq = eqIt(it);
  const meta = getMeta(it.exerciseId, w.gymId, eq, stIt(it));
  const note = exNote(it.exerciseId, w.gymId, eq);
  const all = !!(w.prevAll && w.prevAll[it.id]);
  const cable = itemCable(it);
  const cardio = cardioItem(it);
  const st = cable && !all ? it.station : null;
  const prev = prevOf(it, w, all);
  const ps = prev ? prev.item.sets : [];
  const showPlus = !!meta.plusKg || it.sets.some((s) => s.plus) || ps.some((s) => s.plus);
  let prevLine;
  if (prev) {
    const otherGym = all && prev.session.gymId !== w.gymId ? ` · ${esc(gymName(prev.session.gymId))}` : '';
    const psn = all ? itemStation(prev.session.gymId, prev.item) : '';
    const prevSt = psn ? ` · ${esc(t('stationN', { name: psn }))}` : '';
    const total = cardio ? cardioTxt(cardioSum(prev.item)) : '';
    prevLine = total ? `${t('lastShort')}: ${esc(fmtDate(prev.session.start))} · ${esc(total)}${otherGym}`
      : `${t('lastTime')}: ${esc(fmtDate(prev.session.start))} · ${esc(relDay(prev.session.start))}${otherGym}${prevSt}`;
  } else if (it.equip && eq !== defEquip(it.exerciseId)) prevLine = t(all ? 'neverWithEquip' : 'notWithEquip', { eq: equipLabel(eq).toLowerCase() });
  else prevLine = all ? t('neverDoneEx') : st ? t('notAtThisStation') : t('notAtThisGym');
  const equipBtn = it.equip ? `<button class="chip equip-chip on" data-a="pickEquip" data-item="${it.id}">${icon('dumbbell', 'xs')} ${esc(equipLabel(it.equip))}</button>` : '';
  const stationChip = cable
    ? `<button class="chip station-chip ${it.station ? 'on' : 'ghost'}" data-a="pickStation" data-item="${it.id}">${icon('cable', 'xs')} ${it.station ? esc(stationName(w.gymId, it.station)) : t('chooseStation')}</button>`
    : '';
  const extra = cardio ? '' : `${equipBtn}${stationChip}<button class="chip ghost" data-a="editMeta" data-item="${it.id}">${icon('sliders', 'xs')} ${meta.fields.length ? t('edit') : t('addSettings')}</button>`;
  const noteLine = note
    ? `<button class="ex-note tap" data-a="editNote" data-item="${it.id}">${icon('note', 'xs')} <span>${esc(note)}</span></button>`
    : '';
  return `<section class="ex-card ${it.supersetId ? 'ss' : ''}" id="card-${it.id}">
    ${it.supersetId ? `<div class="ss-label">${icon('link', 'xs')} Superset ${ss[it.supersetId]}</div>` : ''}
    <div class="ex-head">
      <button class="thumb-btn" data-a="exVisual" data-id="${it.exerciseId}" data-gym="${w.gymId || ''}" aria-label="${t('photoAndMuscles')}">${exThumb(it.exerciseId, w.gymId)}</button>
      <button class="ex-name" data-a="exInfo" data-id="${it.exerciseId}">${esc(exName(it.exerciseId))}</button>
      <button class="chip ghost rest-chip" data-a="restStart" data-item="${it.id}">${icon('timer', 'xs')} ${fmtRest(restFor(it.exerciseId))}</button>
      <button class="icon-btn" data-a="exMenu" data-item="${it.id}" aria-label="${t('more')}">${icon('more')}</button>
    </div>
    ${metaChips({ ...meta, note: '' }, extra)}
    ${noteLine}
    <div class="prev-line"><span>${prevLine}</span><button class="seg-mini" data-a="prevToggle" data-item="${it.id}"><span class="${!all ? 'on' : ''}">${cable && it.station ? t('thisStation') : t('thisGym')}</span><span class="${all ? 'on' : ''}">${t('allGymsShort')}</span></button></div>
    <div class="sets ${cardio ? 'blk b' + blockKeys(it.exerciseId).length : showPlus ? 'has-plus' : ''}">
      <div class="set-row head">${cardio ? `<span>${t('colBlock')}</span>${blockKeys(it.exerciseId).map((k) => `<span>${esc(t('bk_' + k))}</span>`).join('')}`
    : `<span>${t('colSet')}</span><span>${t('colPrev')}</span><span>${t('colKg')}</span><span>${t('colReps')}</span>`}<span>${icon('check', 'xs')}</span></div>
      ${it.sets.map((s, i) => rowHTML(it, s, i, ps[i], showPlus)).join('')}
    </div>
    ${cardio ? `<div class="blk-sum" data-blksum="${it.id}">${blockSum(it)}</div>` : ''}
    <button class="add-set" data-a="addSet" data-item="${it.id}">${icon('plus', 'sm')} ${t(cardio ? 'addBlock' : 'addSet')}</button>
  </section>`;
}

function restBar() {
  const r = S.active && S.active.rest;
  if (!r) return '';
  const rem = Math.max(0, Math.ceil((r.end - Date.now()) / 1000));
  return `<div class="rest-bar"><div class="rest-prog" data-tick="restbar" style="width:${Math.min(100, (rem / r.total) * 100)}%"></div>
    <button class="rb-btn" data-a="restAdj" data-d="-15">−15</button>
    <div class="rest-time"><small>${t('rest')}</small><b data-tick="rest">${fmtRest(rem)}</b></div>
    <button class="rb-btn" data-a="restAdj" data-d="15">+15</button>
    <button class="rb-btn skip" data-a="restStop">${t('skip')}</button></div>`;
}

// "Samen met…": vrienden met wie je traint (na afronden krijgen ze een verzoek om te koppelen)
function togetherChip(w) {
  if (!cloud.loggedIn()) return '';
  const ids = (w.together || []).filter((id) => fr.isFriend(id));
  if (!ids.length && !fr.friendIds().length) return '';
  const label = ids.length ? ids.map((id) => fr.nameOf(id).split(' ')[0]).join(', ') : t('togetherShort');
  return `<button class="gym-chip small tog-chip ${ids.length ? 'on' : ''}" data-a="woTogether" aria-label="${t('togetherPick')}">${icon(ids.length ? 'users' : 'userPlus')}<span>${esc(label)}</span></button>`;
}

// Staat je horloge erbij? (views/live.js vult dit in)
let liveChip = () => '';
export function setLiveChip(fn) { liveChip = fn; }

A.woTogether = async () => {
  const w = W();
  if (!w) return;
  await fr.loadAll();
  if (!fr.friendIds().length) { toast(t('togetherNoFriends')); return; }
  const ids = await pickFriends({ title: t('togetherPick'), sub: t('togetherPickSubLive'), selected: w.together || [] });
  if (ids == null || !S.active) return;
  S.active.together = ids;
  saveActiveSoon();
  render();
};

registerView('workout', () => {
  const w = W();
  if (!w) { setTimeout(() => go('home', true), 0); return ''; }
  const ss = ssLetters(w.items);
  return `<header class="wo-head">
      <button class="icon-btn" data-a="woMin" aria-label="${t('minimize')}">${icon('chevD')}</button>
      <button class="wo-title" data-a="woRename"><span class="wo-name">${esc(w.name)}</span><span class="wo-time" data-tick="el">${fmtDur(Date.now() - w.start)}</span></button>
      <button class="btn small primary" data-a="woFinish">${t('finish')}</button>
    </header>
    <div class="wo-meta"><button class="gym-chip small" data-a="woGym">${icon('pin')}<span>${esc(gymName(w.gymId) || t('noGym'))}</span>${icon('chevD', 'sm')}</button>${togetherChip(w)}${liveChip()}<span class="muted small" data-progress>${progressText()}</span></div>
    ${w.items.map((it) => cardHTML(it, ss)).join('') || `<div class="empty card"><p class="muted">${t('emptyWorkoutText')}</p></div>`}
    <button class="btn btn-block secondary" data-a="woAddEx">${icon('plus')} ${t('addExercise')}</button>
    <button class="btn btn-block danger-ghost" data-a="woCancel">${t('cancelWorkout')}</button>
    <div id="rest-slot">${restBar()}</div>`;
}, { noTabs: true, cls: 'wo-screen', after: () => { requestWake(); document.body.classList.toggle('resting', !!(S.active && S.active.rest)); } });

function refreshCard(id) {
  const w = W();
  const it = w.items.find((x) => x.id === id);
  const el = document.getElementById('card-' + id);
  if (!it || !el) { render(); return; }
  el.outerHTML = cardHTML(it, ssLetters(w.items));
  const p = document.querySelector('[data-progress]');
  if (p) p.textContent = progressText();
}

function refreshRest() {
  const slot = document.getElementById('rest-slot');
  if (slot) slot.innerHTML = restBar();
  document.body.classList.toggle('resting', !!(S.active && S.active.rest));
  if (!(S.active && S.active.rest)) document.querySelectorAll('[data-tick="restlabel"]').forEach((e) => { e.textContent = ''; });
}

// ---------- Wijziging van het horloge laten zien ----------
// Ben je net een getal aan het typen, dan wacht die oefening tot je klaar bent
let later = null;
const typingIn = () => { const f = document.activeElement; return f && f.matches && f.matches('.set-row .in') ? f.dataset.item : null; };
export function showRemote({ items = [], order = false, rest = false, head = false }) {
  if (route.name !== 'workout' || !W()) return;
  const busy = typingIn();
  if (order || head) {
    const card = busy && document.getElementById('card-' + busy);
    const it = busy && W().items.find((x) => x.id === busy);
    // Zelfde sets in die oefening: dan kan het even wachten, anders klopt je invoerveld niet meer
    if (card && it && card.querySelectorAll('.set-row[data-row]').length === it.sets.length && !items.includes(busy)) later = { all: true };
    else { later = null; render(); return; }
  } else {
    items.forEach((id) => { if (id === busy) later = later || { ids: [id] }; else refreshCard(id); });
  }
  if (rest) refreshRest();
}
function showLater() {
  if (!later || typingIn()) return;
  const x = later;
  later = null;
  if (route.name !== 'workout' || !W()) return;
  if (x.all) render(); else x.ids.forEach(refreshCard);
}
document.addEventListener('focusout', () => { if (later) setTimeout(showLater, 80); });

const itemOf = (el) => W().items.find((x) => x.id === el.dataset.item);
const setOf = (el) => {
  const it = itemOf(el);
  const i = +el.dataset.i;
  return { it, i, s: it ? it.sets[i] : null };
};

// ---------- Invoer ----------
IN.woKg = (el) => { const { s } = setOf(el); if (!s) return; s.kg = parseNum(el.value); saveActiveSoon(); };
IN.woReps = (el) => {
  const { s } = setOf(el);
  if (!s) return;
  const n = parseInt(el.value, 10);
  s.reps = isNaN(n) ? null : n;
  saveActiveSoon();
};

IN.woBlock = (el) => {
  const { it, s } = setOf(el);
  if (!s) return;
  const k = el.dataset.k;
  const n = k === 'sec' ? parseMin(el.value) : parseNum(el.value);
  s[k] = n != null && n >= 0 && (k === 'sec' || n < 1000) ? n : null;
  showSum(it);
  saveActiveSoon();
};
function showSum(it) {
  const el = document.querySelector(`[data-blksum="${it.id}"]`);
  if (el) el.innerHTML = blockSum(it);
}

// Snelle knoppen (−/+) onder de set die je aan het invullen bent
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (!el.matches || !el.matches('.set-row .in')) return;
  showStepper(el.dataset.item, +el.dataset.i, el.dataset.k);
});
document.addEventListener('pointerdown', (e) => {
  const st = document.querySelector('.stepper');
  if (!st || e.target.closest('.stepper') || e.target.closest('.set-row')) return;
  st.remove();
});

// Cardio: alleen knoppen voor het vak waar je in staat (minuten, km/u, helling of stand)
const BLOCK_STEPS = { sec: [-5, -1, 1, 5], kmh: [-0.5, -0.1, 0.1, 0.5], inc: [-1, -0.5, 0.5, 1], lvl: [-1, 1] };

function showStepper(itemId, i, k = '') {
  const key = itemId + ':' + i;
  const cur = document.querySelector('.stepper');
  if (cur && cur.dataset.key === key && (cur.dataset.k || '') === k) return;
  if (cur) cur.remove();
  const row = document.querySelector(`.set-row[data-row="${key}"]`);
  const w = W();
  if (!row || !w) return;
  const it = w.items.find((x) => x.id === itemId);
  const step = stepFor(it.exerciseId, w.gymId, eqIt(it), stIt(it));
  const div = document.createElement('div');
  div.className = k ? 'stepper bk' : 'stepper';
  div.dataset.key = key;
  div.dataset.k = k;
  div.innerHTML = k ? `<span class="st-lbl">${esc(t('bk_' + k))}</span><div class="st-group">${BLOCK_STEPS[k].map((d) => `<button data-step="${k}" data-d="${d}">${d < 0 ? '−' : '+'}${fmtNum(Math.abs(d))}</button>`).join('')}</div>` : `<div class="st-group"><span class="st-lbl">kg</span><button data-step="kg" data-d="-1">−${fmtNum(step)}</button><button data-step="kg" data-d="1">+${fmtNum(step)}</button></div>
    <div class="st-group"><span class="st-lbl">reps</span><button data-step="reps" data-d="-1">−1</button><button data-step="reps" data-d="1">+1</button></div>`;
  div.addEventListener('pointerdown', (ev) => {
    const b = ev.target.closest('button[data-step]');
    if (!b) return;
    ev.preventDefault();
    applyStep(itemId, i, b.dataset.step, +b.dataset.d);
  });
  div.addEventListener('mousedown', (ev) => ev.preventDefault());
  let anchor = row.closest('.swipe') || row;
  if (anchor.nextElementSibling && anchor.nextElementSibling.classList.contains('set-note')) anchor = anchor.nextElementSibling;
  anchor.after(div);
}

function applyStep(itemId, i, field, d) {
  const w = W();
  const it = w.items.find((x) => x.id === itemId);
  const s = it && it.sets[i];
  const row = document.querySelector(`.set-row[data-row="${itemId}:${i}"]`);
  if (!s || !row) return;
  if (BLOCK_STEPS[field]) {
    const inp = row.querySelector(`[data-k="${field}"]`);
    const base = s[field] != null ? s[field] : (field === 'sec' ? parseMin(inp.placeholder) : parseNum(inp.placeholder)) || 0;
    s[field] = Math.max(0, Math.round((base + d * (field === 'sec' ? 60 : 1)) * 100) / 100);
    inp.value = blockTxt(field, s[field]);
    showSum(it);
  } else if (field === 'kg') {
    const inp = row.querySelector('[data-in="woKg"]');
    const step = stepFor(it.exerciseId, w.gymId, eqIt(it), stIt(it));
    const base = s.kg != null ? s.kg : parseNum(inp.placeholder) || 0;
    s.kg = Math.max(0, Math.round((base + d * step) * 1000) / 1000);
    inp.value = fmtNum(s.kg);
  } else {
    const inp = row.querySelector('[data-in="woReps"]');
    const base = s.reps != null ? s.reps : parseInt(inp.placeholder, 10) || 0;
    s.reps = Math.max(0, base + d);
    inp.value = s.reps;
  }
  saveActiveSoon();
}

// ---------- Sets ----------
// Records: zwaarste gewicht, beste geschatte 1RM, of een rep-record (nog nooit zoveel reps met
// dit gewicht of zwaarder; zo kan ook een back-off set een record zijn). Alleen binnen hetzelfde
// materiaal, en op een kabelstation alleen dat station (andere katrol = ander gewicht).
function prCheck(it, set, w) {
  if (!isWork(set) || !set.reps) return null;
  const r = records(it.exerciseId, w.gymId, w.id, stIt(it), eqIt(it));
  if (!r.maxKg) return null;
  const kg = effKg(set, it.exerciseId, w.gymId, eqIt(it), stIt(it)) || 0;
  const e = e1rm(kg, set.reps);
  let bestKg = r.maxKg.kg;
  let bestE = r.maxE1rm ? r.maxE1rm.v : 0;
  let bestReps = 0;
  for (const x of r.all) if (x.kg >= kg - 1e-9 && x.reps > bestReps) bestReps = x.reps;
  for (const x of w.items) {
    if (!sameKind(x, it)) continue;
    for (const s of x.sets) {
      if (s === set || !s.done || !isWork(s) || !s.reps) continue;
      const k = effKg(s, x.exerciseId, w.gymId, eqIt(x), stIt(x)) || 0;
      bestKg = Math.max(bestKg, k);
      bestE = Math.max(bestE, e1rm(k, s.reps));
      if (k >= kg - 1e-9) bestReps = Math.max(bestReps, s.reps);
    }
  }
  if (kg > bestKg + 1e-9) return { pr: 'kg', was: bestKg };
  if (e > bestE + 1e-9) return { pr: 'e1rm', was: Math.round(bestE * 10) / 10 };
  if (set.reps > bestReps) return { pr: 'reps', was: bestReps };
  return null;
}
function markPR(it, s, w = W()) {
  const r = prCheck(it, s, w);
  s.pr = r ? r.pr : null;
  s.prWas = r ? r.was : null;
  return r;
}
// Set die op het horloge is afgevinkt: records nalopen. Geeft de tekst voor de melding, of ''.
export function remoteDone(it, s, w = W()) {
  const pr = markPR(it, s, w);
  const vol = volCheck(it, w);
  const name = exName(it.exerciseId);
  if (pr) return prText(name, s, effKg(s, it.exerciseId, w.gymId, eqIt(it), stIt(it)));
  return vol ? volText(name, vol.vol, vol.was) : '';
}
// Volume-record: meer totaal volume (kg × reps) voor deze oefening dan in welke eerdere workout ook.
// Het record komt op het item waarmee je erover ging; geeft true als het net is gehaald.
function volCheck(it, w = W()) {
  const kin = w.items.filter((x) => sameKind(x, it));
  const best = bestSessionVol(it.exerciseId, w.gymId, w.id, stIt(it), eqIt(it));
  const today = kin.reduce((n, x) => n + itemVol(x, w.gymId, true), 0);
  const holder = kin.find((x) => x.volPr);
  if (!(best > 0 && today > best + 1e-9)) {
    kin.forEach((x) => { x.volPr = false; x.volWas = null; });
    return null;
  }
  if (holder) { holder.volWas = best; return null; } // al gehaald: geen tweede melding
  it.volPr = true;
  it.volWas = best;
  return { vol: today, was: best };
}

// Alle sets van een workout in één keer afvinken, met records erbij (workout van het horloge, zie watch.js)
export function checkAll(w) {
  w.items.forEach((it) => it.sets.forEach((s) => { s.done = true; markPR(it, s, w); }));
  w.items.forEach((it) => volCheck(it, w));
}

// Lege vakken krijgen de waarde van de vorige keer. Geeft het vak terug dat nog leeg is, of null als het klopt.
function takePrev(row, s) {
  if (s.type === 'c') {
    row.querySelectorAll('[data-in="woBlock"]').forEach((x) => {
      const k = x.dataset.k;
      if (s[k] == null && x.value === '') s[k] = k === 'sec' ? parseMin(x.placeholder) : parseNum(x.placeholder);
    });
    return s.sec ? null : row.querySelector('[data-k="sec"]');
  }
  const kgIn = row.querySelector('[data-in="woKg"]');
  const repIn = row.querySelector('[data-in="woReps"]');
  if (s.kg == null && kgIn.value === '' && parseNum(kgIn.placeholder) != null) s.kg = parseNum(kgIn.placeholder);
  if (s.reps == null && /^\d+$/.test(repIn.placeholder)) s.reps = +repIn.placeholder;
  return s.reps ? null : repIn;
}

A.toggleDone = (el) => {
  const { it, s } = setOf(el);
  if (!s) return;
  const row = el.closest('.set-row');
  if (!s.done) {
    const empty = takePrev(row, s);
    if (empty) {
      row.classList.remove('shake');
      void row.offsetWidth;
      row.classList.add('shake');
      empty.focus();
      return;
    }
    s.done = true;
    s.doneAt = Date.now();
    const pr = markPR(it, s);
    const vol = volCheck(it);
    const name = exName(it.exerciseId);
    const volMsg = vol ? volText(name, vol.vol, vol.was) : '';
    if (pr) {
      toast(prText(name, s, effKg(s, it.exerciseId, W().gymId, eqIt(it), stIt(it))), 'trophy');
      if (vol) setTimeout(() => toast(volMsg, 'trophy'), 2600);
    } else if (vol) toast(volMsg, 'trophy');
  } else {
    s.done = false;
    s.pr = null;
    s.prWas = null;
    volCheck(it);
  }
  saveActiveSoon();
  syncTimers();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  refreshCard(it.id);
};

A.copyPrev = (el) => {
  const { it, s, i } = setOf(el);
  const w = W();
  const all = w.prevAll && w.prevAll[it.id];
  const prev = prevOf(it, w, all);
  const p = prev && prev.item.sets[i];
  if (!p || !s) return;
  s.kg = p.kg;
  s.reps = p.reps;
  s.plus = p.plus || 0;
  saveActiveSoon();
  refreshCard(it.id);
};

A.cyclePlus = (el) => {
  const { it, s } = setOf(el);
  s.plus = ((s.plus || 0) + 1) % 3;
  saveActiveSoon();
  refreshCard(it.id);
};

A.prevToggle = (el) => {
  const w = W();
  const it = itemOf(el);
  w.prevAll = w.prevAll || {};
  w.prevAll[it.id] = !w.prevAll[it.id];
  saveActiveSoon();
  refreshCard(it.id);
};

A.setMenu = async (el) => {
  const { it, s, i } = setOf(el);
  const c = s.type === 'c';
  const opts = c ? [] : SET_TYPES.map((tp) => ({ label: t('type_' + tp), value: 'type:' + tp, checked: s.type === tp }));
  opts.push({ label: t(s.note ? 'editSetNote' : c ? 'addBlockNote' : 'addSetNote'), value: 'note', icon: 'note' });
  opts.push({ label: t(c ? 'delBlock' : 'deleteSet'), value: 'del', icon: 'trash', danger: true });
  const v = await actionSheet({ title: t(c ? 'blockN' : 'setN', { n: setLabel(it.sets, i) }), sub: exName(it.exerciseId), options: opts });
  if (!v) return;
  if (v.startsWith('type:')) s.type = v.slice(5);
  else if (v === 'note') {
    const n = await promptText({ title: t(c ? 'blockNote' : 'setNote'), value: s.note || '', placeholder: t(c ? 'blockNotePh' : 'setNotePh') });
    if (n === null) return;
    s.note = n;
  } else if (v === 'del') {
    const j = it.sets.indexOf(s); // intussen kan er op het horloge iets zijn veranderd
    if (j < 0 || !W()) return;
    it.sets.splice(j, 1);
    volCheck(it);
  }
  saveActiveSoon();
  refreshCard(it.id);
};

// ---------- Set verwijderen: naar links swipen → prullenbak ----------
const SWIPE_W = 88;
let sw = null;
let swallowAt = 0;

function setSwipe(wrap, x, anim) {
  const row = wrap && wrap.querySelector('.set-row');
  if (!row) return;
  row.style.transition = anim ? '' : 'none';
  row.style.transform = x ? `translateX(${x}px)` : '';
  wrap.classList.toggle('moving', x < 0);
  wrap.classList.toggle('open', x <= -SWIPE_W);
}
function closeSwipes(except) {
  document.querySelectorAll('.swipe.open, .swipe.moving').forEach((x) => { if (x !== except) setSwipe(x, 0, true); });
}

document.addEventListener('pointerdown', (e) => {
  const wrap = e.target.closest && e.target.closest('.swipe');
  if (!wrap) { closeSwipes(); return; }
  if (e.target.closest('.swipe-del')) return;
  closeSwipes(wrap);
  const open = wrap.classList.contains('open');
  sw = { id: e.pointerId, wrap, x0: e.clientX, y0: e.clientY, base: open ? -SWIPE_W : 0, x: open ? -SWIPE_W : 0, mode: null, wasOpen: open };
});
document.addEventListener('pointermove', (e) => {
  if (!sw || e.pointerId !== sw.id) return;
  const dx = e.clientX - sw.x0;
  const dy = e.clientY - sw.y0;
  if (!sw.mode) {
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      sw.mode = 'h';
      const st = document.querySelector('.stepper');
      if (st && sw.wrap.contains(document.activeElement)) st.remove();
      if (sw.wrap.contains(document.activeElement)) document.activeElement.blur();
    } else if (Math.abs(dy) > 10) { sw = null; return; } else return;
  }
  let x = Math.min(0, sw.base + dx);
  if (x < -SWIPE_W) x = -SWIPE_W + (x + SWIPE_W) * 0.3; // elastisch voorbij de knop
  sw.x = x;
  setSwipe(sw.wrap, x, false);
});
function endSwipe(e, cancel) {
  if (!sw || e.pointerId !== sw.id) return;
  const s = sw;
  sw = null;
  if (s.mode === 'h') {
    swallowAt = Date.now();
    setSwipe(s.wrap, !cancel && s.x < -SWIPE_W / 2 ? -SWIPE_W : 0, true);
  } else if (s.wasOpen && !cancel) {
    // Tik op een opengeschoven rij: alleen dichtschuiven
    swallowAt = Date.now();
    setSwipe(s.wrap, 0, true);
  }
}
document.addEventListener('pointerup', (e) => endSwipe(e, false));
document.addEventListener('pointercancel', (e) => endSwipe(e, true));
// De klik die direct na een swipe volgt mag niets aanvinken of openen
document.addEventListener('click', (e) => {
  if (swallowAt && Date.now() - swallowAt < 600) { e.preventDefault(); e.stopPropagation(); }
  swallowAt = 0;
}, true);

A.swipeDel = (el) => {
  const { it, i, s } = setOf(el);
  if (!s) return;
  it.sets.splice(i, 1);
  volCheck(it);
  saveActiveSoon();
  refreshCard(it.id);
  toast(t(s.type === 'c' ? 'blockGone' : 'setDeleted'), 'trash', {
    label: t('undo'),
    fn: () => {
      const w = W();
      if (!w || !w.items.includes(it)) return;
      it.sets.splice(Math.min(i, it.sets.length), 0, s);
      volCheck(it);
      saveActiveSoon();
      refreshCard(it.id);
    },
  });
};

// ---------- Kabelstation kiezen ----------
A.pickStation = async (el) => {
  const w = W();
  const it = itemOf(el);
  if (!it) return;
  const g = gymById(w.gymId);
  if (!g) { toast(t('stationNeedsGym'), 'pin'); return; }
  const list = stationsOf(w.gymId);
  const opts = list.map((st) => {
    const p = lastFor(it.exerciseId, w.gymId, true, w.id, st.id, eqIt(it));
    // Standen van dit station (bijv. "Hoogte 5") en wat je er de vorige keer deed
    const fs = getMeta(it.exerciseId, w.gymId, eqIt(it), st.id).fields.filter((f) => f.value).map((f) => [f.label, f.value].filter(Boolean).join(' ')).join(', ');
    const last = p ? `${t('lastTime')}: ${fmtDate(p.session.start)} · ${p.item.sets.map((x) => fmtSet(x)).join(', ')}` : '';
    return { label: st.name, sub: [fs, last].filter(Boolean).join(' · '), value: 'st:' + st.id, icon: 'cable', checked: it.station === st.id };
  });
  opts.push({ label: t('stationNew'), value: 'new', icon: 'plus' });
  if (it.station) opts.push({ label: t('stationNone'), value: 'none', icon: 'x' });
  if (list.length) opts.push({ label: t('stationManage'), value: 'manage', icon: 'note' });
  const v = await actionSheet({ title: t('whichStation'), sub: `${exName(it.exerciseId)} · ${g.name}`, options: opts });
  if (!v) return;
  let next = it.station;
  if (v === 'manage') { await manageStations(g); refreshCard(it.id); return; }
  if (v === 'none') next = null;
  else if (v === 'new') {
    const name = await promptText({ title: t('stationNew'), text: t('stationNewText'), placeholder: t('stationPh') });
    if (!name) return;
    const same = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (same) next = same.id;
    else {
      const st = { id: uid(), name };
      g.stations = [...list, st];
      persist('gyms');
      next = st.id;
    }
  } else next = v.slice(3);
  if (next === it.station) return;
  it.station = next;
  refill(it);
  saveActiveSoon();
  refreshCard(it.id);
};

async function manageStations(g) {
  for (;;) {
    const list = g.stations || [];
    if (!list.length) return;
    const v = await actionSheet({ title: t('stationManage'), sub: g.name, options: list.map((st) => ({ label: st.name, value: st.id, icon: 'cable' })) });
    if (!v) return;
    const st = list.find((x) => x.id === v);
    const a = await actionSheet({ title: st.name, options: [{ label: t('rename'), value: 'ren', icon: 'note' }, { label: t('delete'), value: 'del', icon: 'trash', danger: true }] });
    if (a === 'ren') {
      const n = await promptText({ title: t('rename'), value: st.name });
      if (n) { st.name = n; persist('gyms'); }
    } else if (a === 'del') {
      const ok = await confirmDialog({ title: t('stationDeleteQ', { name: st.name }), text: t('stationDeleteText'), ok: t('delete'), danger: true });
      if (!ok) continue;
      g.stations = list.filter((x) => x.id !== st.id);
      persist('gyms');
      if (S.active) S.active.items.forEach((x) => { if (x.station === st.id) x.station = null; });
      saveActiveSoon();
    }
  }
}

A.addSet = (el) => {
  const it = itemOf(el);
  const w = W();
  const prev = prevOf(it, w, false);
  const i = it.sets.length;
  const p = prev && prev.item.sets[i];
  const last = it.sets[i - 1];
  const src = p || last;
  if (cardioItem(it)) it.sets.push(newBlock(it.exerciseId, src));
  else it.sets.push({ id: uid(), type: 'n', kg: src ? src.kg : null, reps: src ? src.reps : null, plus: src ? src.plus || 0 : 0, target: null, done: false, note: '' });
  saveActiveSoon();
  refreshCard(it.id);
};

A.editMeta = (el) => {
  const it = itemOf(el);
  openMetaEditor(it.exerciseId, W().gymId, () => refreshCard(it.id), eqIt(it), stIt(it));
};

// Vaste notitie bij deze oefening in deze gym (blijft staan voor de volgende keer)
async function editExNote(it) {
  const w = W();
  const eq = eqIt(it);
  const cur = exNote(it.exerciseId, w.gymId, eq);
  const where = gymName(w.gymId) || t('noGym');
  const n = await promptText({ title: t('exerciseNote'), text: t('exerciseNoteSticky', { gym: where }), value: cur, placeholder: t('exerciseNotePh') });
  if (n === null || !W()) return;
  setExNote(it.exerciseId, w.gymId, eq, n.trim());
  refreshCard(it.id);
}
A.editNote = (el) => { const it = itemOf(el); if (it) editExNote(it); };

// Materiaal kiezen (bijv. kabel in plaats van machine): eigen vorige keer, standen en records
async function chooseEquip(it) {
  const w = W();
  const v = await pickEquip(it.exerciseId, it.equip);
  if (!v || !W()) return;
  const next = v === defEquip(it.exerciseId) ? null : v;
  if (next === (it.equip || null)) return;
  it.equip = next;
  it.station = startStation(it.exerciseId, w.gymId, next);
  refill(it);
  volCheck(it);
  saveActiveSoon();
  refreshCard(it.id);
  toast(t('equipSet', { eq: equipLabel(eqIt(it)) }), 'dumbbell');
}
A.pickEquip = (el) => { const it = itemOf(el); if (it) chooseEquip(it); };

A.exInfo = (el) => go('ex/' + el.dataset.id);

// ---------- Oefening-menu ----------
A.exMenu = async (el) => {
  const w = W();
  const it = itemOf(el);
  let idx = w.items.indexOf(it);
  const cardio = cardioItem(it);
  const opts = [
    { label: t('swapExercise'), value: 'swap', icon: 'swap' },
    cardio ? null : { label: t('equipN', { eq: equipLabel(eqIt(it)) }), value: 'equip', icon: 'dumbbell' },
    cardio ? null : { label: t('machineSettings'), value: 'meta', icon: 'sliders' },
    { label: exNote(it.exerciseId, w.gymId, eqIt(it)) ? t('editNote') : t('addNote'), value: 'note', icon: 'note' },
    { label: t('restTimeN', { t: fmtRest(restFor(it.exerciseId)) }), value: 'rest', icon: 'timer' },
    it.supersetId ? { label: t('removeSuperset'), value: 'ssoff', icon: 'link' } : idx < w.items.length - 1 ? { label: t('supersetNext'), value: 'sson', icon: 'link' } : null,
    idx > 0 ? { label: t('moveUp'), value: 'up', icon: 'up' } : null,
    idx < w.items.length - 1 ? { label: t('moveDown'), value: 'down', icon: 'down' } : null,
    { label: t('viewHistory'), value: 'hist', icon: 'chart' },
    { label: t('removeExercise'), value: 'del', icon: 'trash', danger: true },
  ].filter(Boolean);
  const v = await actionSheet({ title: exName(it.exerciseId), options: opts });
  if (!v || W() !== w || !w.items.includes(it)) return;
  idx = w.items.indexOf(it); // intussen kan er op het horloge iets zijn veranderd
  if (v === 'swap') return swapExercise(it);
  if (v === 'equip') return chooseEquip(it);
  if (v === 'meta') return openMetaEditor(it.exerciseId, w.gymId, () => refreshCard(it.id), eqIt(it), stIt(it));
  if (v === 'hist') return go('ex/' + it.exerciseId);
  if (v === 'note') return editExNote(it);
  if (v === 'rest') {
    const sec = await pickRest(restFor(it.exerciseId));
    if (!sec) return;
    const ex = exById(it.exerciseId);
    if (ex) { ex.rest = sec; persist('exercises'); }
  } else if (v === 'sson') {
    const next = w.items[idx + 1];
    if (!next) return;
    const sid = next.supersetId || uid();
    it.supersetId = sid;
    next.supersetId = sid;
  } else if (v === 'ssoff') {
    const sid = it.supersetId;
    it.supersetId = null;
    const restSs = w.items.filter((x) => x.supersetId === sid);
    if (restSs.length === 1) restSs[0].supersetId = null;
  } else if (v === 'up' || v === 'down') {
    const j = v === 'up' ? idx - 1 : idx + 1;
    if (!w.items[j]) return;
    [w.items[idx], w.items[j]] = [w.items[j], w.items[idx]];
  } else if (v === 'del') {
    if (it.sets.some((s) => s.done)) {
      const ok = await confirmDialog({ title: t('removeExerciseQ'), text: t('removeExerciseText'), ok: t('delete'), danger: true });
      if (!ok || W() !== w || !w.items.includes(it)) return;
    }
    w.items.splice(w.items.indexOf(it), 1);
  }
  saveActiveSoon();
  render();
};

function swapExercise(it) {
  const w = W();
  openPicker({
    title: t('swapExercise'),
    onPick: async ([id]) => {
      if (it.sets.some((s) => s.done)) {
        const ok = await confirmDialog({ title: t('swapDoneTitle'), text: t('swapDoneText'), ok: t('swap') });
        if (!ok) return;
      }
      if (W() !== w || !w.items.includes(it)) return;
      it.id = uid(); // voor het horloge een andere oefening op dezelfde plek
      it.equip = lastEquip(id, w.gymId);
      it.station = startStation(id, w.gymId, it.equip);
      const prev = lastFor(id, w.gymId, true, w.id, it.station, eqOf(id, it));
      const ps = prev ? prev.item.sets : [];
      it.exerciseId = id;
      it.volPr = false;
      it.sets = fillSets(id, setsFor(id, it.sets, ps), ps);
      saveActiveSoon();
      render();
      toast(t('swapped', { ex: exName(id) }), 'swap');
    },
  });
}

A.woAddEx = () => {
  const w = W();
  openPicker({
    multi: true,
    title: t('addExercise'),
    onPick: (ids) => {
      ids.forEach((id) => w.items.push(makeItem(id, w.gymId)));
      saveActiveSoon();
      render();
      const last = w.items[w.items.length - 1];
      const el = last && document.getElementById('card-' + last.id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  });
};

// ---------- Kop ----------
A.woMin = () => go('home');
A.resumeWo = () => go('workout');
A.woRename = async () => {
  const n = await promptText({ title: t('workoutName'), value: W().name });
  if (!n) return;
  W().name = n;
  saveActiveSoon();
  render();
};

A.woGym = async () => {
  const w = W();
  const g = await pickGym({ current: w.gymId, title: t('whichGym') });
  if (!g || g === 'all' || g === w.gymId) return;
  w.gymId = g;
  S.settings.gymId = g;
  persist('settings');
  const tpl = S.templates.find((x) => x.id === w.templateId);
  w.items.forEach((it) => {
    // Stations horen bij één gym: bij een andere gym opnieuw de laatst gebruikte daar pakken
    if (it.sets.some((s) => s.done)) { if (it.station && !stationsOf(g).some((x) => x.id === it.station)) it.station = null; return; }
    let ex = it.exerciseId;
    let ti = null;
    if (tpl && it.tplItemId && it.exerciseId === it.origExId) {
      ti = tpl.items.find((x) => x.id === it.tplItemId) || null;
      if (ti && !tpl.gymId) ex = resolveEx(tpl, ti, g);
    }
    it.equip = startEquip(ex, g, ti);
    it.station = startStation(ex, g, it.equip);
    const prev = lastFor(ex, g, true, w.id, it.station, eqOf(ex, it));
    const ps = prev ? prev.item.sets : [];
    it.exerciseId = ex;
    it.origExId = ex;
    it.sets = fillSets(ex, setsFor(ex, it.sets, ps, ti), ps);
  });
  saveActiveSoon();
  render();
};

// ---------- Rusttimer ----------
let actx = null;
function unlockAudio() {
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
  } catch (e) { /* geen audio */ }
}
function beep() {
  if (!actx) return;
  try {
    const now = actx.currentTime;
    [0, 0.28, 0.56].forEach((d, i) => {
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.frequency.value = i === 2 ? 1320 : 880;
      o.connect(g);
      g.connect(actx.destination);
      g.gain.setValueAtTime(0.0001, now + d);
      g.gain.exponentialRampToValueAtTime(0.5, now + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + d + 0.2);
      o.start(now + d);
      o.stop(now + d + 0.22);
    });
  } catch (e) { /* negeren */ }
}

A.restStart = (el) => {
  const it = itemOf(el);
  unlockAudio();
  const sec = restFor(it.exerciseId);
  const w = W();
  w.rest = { end: Date.now() + sec * 1000, total: sec, fired: false };
  w.restEnd = w.rest.end; // voor de pauzemelding (nooit tijdens of vlak na de rust)
  saveActiveSoon();
  syncTimers(true);
  refreshRest();
};
A.restAdj = (el) => {
  const w = W();
  const r = w.rest;
  if (!r) return;
  const d = +el.dataset.d;
  r.end = Math.max(Date.now(), r.end + d * 1000);
  r.total = Math.max(1, r.total + d);
  w.restEnd = r.end;
  saveActiveSoon();
  syncTimers();
  tick();
};
A.restStop = () => {
  const w = W();
  w.rest = null;
  w.restEnd = Date.now();
  saveActiveSoon();
  syncTimers(true);
  refreshRest();
};

export function tick() {
  const w = S.active;
  if (!w) return;
  const now = Date.now();
  showLater();
  document.querySelectorAll('[data-tick="el"]').forEach((e) => { e.textContent = fmtDur(now - w.start); });
  const r = w.rest;
  if (!r) return;
  const rem = Math.max(0, Math.ceil((r.end - now) / 1000));
  document.querySelectorAll('[data-tick="rest"]').forEach((e) => { e.textContent = fmtRest(rem); });
  document.querySelectorAll('[data-tick="restbar"]').forEach((e) => { e.style.width = Math.min(100, (rem / r.total) * 100) + '%'; });
  document.querySelectorAll('[data-tick="restlabel"]').forEach((e) => { e.textContent = `· ${t('rest')} ${fmtRest(rem)}`; });
  // Op de achtergrond: de server stuurt de melding; afhandelen zodra de app weer zichtbaar is
  if (rem <= 0 && !r.fired && document.visibilityState !== 'hidden') {
    r.fired = true;
    syncTimers(true); // wekker op de server wissen: de app meldt het nu zelf
    if (now - r.end < 3000) beep(); // niet achteraf piepen als de app net weer opengaat
    toast(t('restDone'), 'timer');
    const bar = document.querySelector('.rest-bar');
    if (bar) bar.classList.add('finished');
    setTimeout(() => {
      if (S.active && S.active.rest === r) { S.active.rest = null; saveActiveSoon(); refreshRest(); }
    }, 2500);
  }
}

// ---------- Scherm aan houden ----------
let wake = null;
async function requestWake() {
  if (!S.settings.wakeLock || !S.active || !('wakeLock' in navigator) || wake) return;
  try {
    wake = await navigator.wakeLock.request('screen');
    wake.addEventListener('release', () => { wake = null; });
  } catch (e) { wake = null; }
}
function releaseWake() { if (wake) { wake.release().catch(() => {}); wake = null; } }
document.addEventListener('visibilitychange', () => {
  // Bij wegklikken/vergrendelen de wekkers nog één keer bijwerken (bijv. aangepaste kg of reps in de meldingstekst)
  if (S.active) syncTimers(true);
  if (document.visibilityState === 'hidden') flushActive();
  else if (S.active && route.name === 'workout') requestWake();
});

// ---------- Afronden ----------
function diffTemplate(tpl, w) {
  const lines = [];
  for (const it of w.items) {
    const ti = it.tplItemId && tpl.items.find((x) => x.id === it.tplItemId);
    if (!ti) { lines.push('+ ' + exName(it.exerciseId)); continue; }
    if (it.exerciseId !== it.origExId) lines.push(`⇄ ${exName(it.origExId)} → ${exName(it.exerciseId)}`);
    else if (isCardioEx(it.exerciseId) === isCardioEx(ti.exerciseId)) { // alternatief van de andere soort: aantal zegt niets
      const was = fitSets(it.exerciseId, ti.sets);
      if (it.sets.length !== was.length || it.sets.some((s, i) => s.type !== ((was[i] && was[i].type) || 'n'))) {
        const cardio = cardioItem(it);
        lines.push(`${exName(it.exerciseId)}: ${nSetsTxt(was.length, cardio)} → ${nSetsTxt(it.sets.length, cardio)}`);
      }
    }
  }
  for (const ti of tpl.items) if (!w.items.some((it) => it.tplItemId === ti.id)) lines.push('− ' + exName(resolveEx(tpl, ti, w.gymId)));
  const order = w.items.filter((it) => it.tplItemId && tpl.items.some((x) => x.id === it.tplItemId)).map((it) => it.tplItemId);
  const tplOrder = tpl.items.map((x) => x.id).filter((id) => order.includes(id));
  if (order.join() !== tplOrder.join()) lines.push(t('orderChanged'));
  const ssChanged = w.items.some((it) => {
    const ti = it.tplItemId && tpl.items.find((x) => x.id === it.tplItemId);
    return ti && !!ti.supersetId !== !!it.supersetId;
  });
  if (ssChanged) lines.push(t('supersetsChanged'));
  return lines;
}

function applyTemplate(tpl, w) {
  tpl.items = w.items.map((it) => {
    const old = it.tplItemId && tpl.items.find((x) => x.id === it.tplItemId);
    const sets = it.sets.map((s, i) => {
      const o = { type: s.type };
      const prevT = old && old.sets[i] && old.sets[i].reps;
      if (prevT) o.reps = prevT;
      return o;
    });
    if (!old) return { id: uid(), exerciseId: it.exerciseId, alts: {}, equips: { [gymKey(w.gymId)]: it.equip || null }, supersetId: it.supersetId || null, sets };
    const ti = { ...old, alts: { ...(old.alts || {}) }, sets, supersetId: it.supersetId || null };
    if (it.exerciseId !== it.origExId) {
      if (!tpl.gymId && w.gymId) {
        if (it.exerciseId === ti.exerciseId) delete ti.alts[w.gymId];
        else ti.alts[w.gymId] = it.exerciseId;
      } else ti.exerciseId = it.exerciseId;
    }
    if (isCardioEx(it.exerciseId) !== isCardioEx(ti.exerciseId)) ti.sets = old.sets; // cardio als alternatief in deze gym
    return ti;
  });
  persist('templates');
}

export function discardActive() {
  endLive(S.active, { gone: true });
  S.active = null;
  persist('active');
  syncTimers(true);
  releaseWake();
  document.body.classList.remove('resting');
  go('home', true);
}

A.woCancel = async () => {
  const w = W();
  const ok = await confirmDialog({ title: t('cancelWorkoutQ'), text: t('cancelWorkoutText'), ok: t('discardWorkout'), danger: true });
  if (ok && w && W() === w) discardActive();
};

// Van een workout met afgevinkte sets naar een sessie in de historie
export function buildSession(w, end) {
  return {
    id: w.id,
    templateId: w.templateId,
    name: w.name,
    gymId: w.gymId,
    start: w.start,
    end,
    items: w.items.map((it) => {
      const eq = eqIt(it);
      return {
        exerciseId: it.exerciseId,
        supersetId: it.supersetId || null,
        note: exNote(it.exerciseId, w.gymId, eq),
        ...(it.equip ? { equip: it.equip } : {}),
        // Kabelstation: id voor "vorige keer", naam als momentopname (ook leesbaar voor vrienden)
        ...(it.station && itemCable(it) ? { station: it.station, stationName: stationName(w.gymId, it.station) } : {}),
        ...(it.volPr ? { volPr: true, volWas: it.volWas } : {}),
        meta: snapshotMeta(it.exerciseId, w.gymId, eq, stIt(it)),
        sets: it.sets.filter((s) => s.done).map((s) => ({
          type: s.type, kg: s.kg, reps: s.reps, plus: s.plus || 0, note: s.note || '', pr: s.pr || null,
          ...(s.pr && s.prWas != null ? { prWas: s.prWas } : {}),
          ...(s.type === 'c' ? Object.fromEntries(['sec', 'kmh', 'inc', 'lvl'].filter((k) => s[k] != null).map((k) => [k, s[k]])) : {}),
        })),
      };
    }).filter((it) => it.sets.length),
  };
}

A.woFinish = async () => {
  const w = W();
  const pending = [];
  w.items.forEach((it) => it.sets.forEach((s) => { if (!s.done && (s.type === 'c' ? s.sec : s.reps)) pending.push({ it, s }); }));
  const doneCount = w.items.reduce((n, it) => n + it.sets.filter((s) => s.done).length, 0);
  if (pending.length) {
    const c = await choose({
      title: t('finishTitle'),
      text: t(pending.some(({ s }) => s.type === 'c') ? 'uncheckedTextC' : 'uncheckedText', { n: pending.length }),
      options: [
        { label: t('checkAllFinish'), value: 'all', primary: true },
        { label: t('ignoreUnchecked'), value: 'drop' },
        { label: t('keepTraining'), value: null },
      ],
    });
    if (!c || W() !== w) return;
    if (c === 'all') pending.forEach(({ it, s }) => { s.done = true; s.doneAt = Date.now(); markPR(it, s); });
  } else if (!doneCount) {
    const ok = await confirmDialog({ title: t('noSetsTitle'), text: t('noSetsText'), ok: t('discardWorkout'), danger: true });
    if (ok && W() === w) discardActive();
    return;
  } else {
    const ok = await confirmDialog({ title: t('finishTitle'), text: t('finishText'), ok: t('finish') });
    if (!ok || W() !== w) return;
  }
  const tpl = S.templates.find((x) => x.id === w.templateId);
  if (tpl) {
    const changes = diffTemplate(tpl, w);
    if (changes.length) {
      const c = await choose({
        title: t('updateTplTitle', { name: tpl.name }),
        text: changes.join('\n'),
        options: [{ label: t('keepTpl'), value: 'no' }, { label: t('updateTpl'), value: 'yes', primary: true }],
      });
      if (W() !== w) return; // intussen op het horloge afgerond
      if (c === 'yes') applyTemplate(tpl, w);
    }
    rememberEquips(tpl, w);
  }
  // Volume-records nog één keer nalopen (sets kunnen intussen zijn verwijderd of afgevinkt)
  w.items.forEach((it) => volCheck(it));
  const session = buildSession(w, Date.now());
  if (!tpl && session.items.length) {
    const c = await choose({
      title: t('saveAsTplQ'),
      text: t('saveAsTplText'),
      options: [{ label: t('no'), value: false }, { label: t('saveAsTpl'), value: true, primary: true }],
    });
    if (W() !== w) return;
    if (c) {
      const k = gymKey(w.gymId);
      const nt = { id: uid(), name: w.name, gymId: w.gymId || null, note: '', items: session.items.map((it) => ({ id: uid(), exerciseId: it.exerciseId, alts: {}, equips: { [k]: it.equip || null }, supersetId: it.supersetId, sets: it.sets.map((s) => ({ type: s.type })) })) };
      S.templates.push(nt);
      session.templateId = nt.id;
      persist('templates');
    }
  }
  endLive(w, { end: session.end });
  if (afterFinish) await afterFinish(w);
  await saveFinished(w, session);
};

// Haakje voor samen trainen: workout onthouden voor het geval het horloge nog sets nastuurt
let afterFinish = null;
export function setAfterFinish(fn) { afterFinish = fn; }

// Het schema onthoudt per gym met welk materiaal je elke oefening deed
function rememberEquips(tpl, w) {
  let changed = false;
  for (const it of w.items) {
    const ti = it.tplItemId && it.exerciseId === it.origExId && tpl.items.find((x) => x.id === it.tplItemId);
    if (!ti || !it.sets.some((s) => s.done)) continue;
    const k = gymKey(w.gymId);
    const val = it.equip || null;
    if (!ti.equips || ti.equips[k] !== val) { ti.equips = { ...(ti.equips || {}), [k]: val }; changed = true; }
  }
  if (changed) persist('templates');
}

async function saveFinished(w, session) {
  // Al een krachttraining uit Garmin binnen voor deze workout? Die gaat erin op (hartslag en kcal erbij).
  await absorbGarmin(session).catch(() => {});
  await putSession(session);
  const together = (w.together || []).filter((id) => fr.isFriend(id));
  if (together.length) fr.queueTogether(session, together);
  S.active = null;
  await persist('active');
  syncTimers(true);
  releaseWake();
  document.body.classList.remove('resting');
  // Overzicht van de workout; daarna (bij "Klaar") de vraag of je samen trainde
  showSummary(session, together);
}

// Op het horloge afgerond: hier meteen bewaren. Pas daarna de vraag of je schema mee moet veranderen.
export async function finishRemote(w, { end, ...extra }) {
  const tpl = S.templates.find((x) => x.id === w.templateId);
  if (tpl) rememberEquips(tpl, w);
  w.items.forEach((it) => volCheck(it, w));
  const session = { ...buildSession(w, end && end > w.start ? end : Date.now()), ...extra };
  if (!session.items.length) { discardActive(); return null; }
  const changes = tpl ? diffTemplate(tpl, w) : [];
  await saveFinished(w, session);
  if (changes.length) {
    setTimeout(async () => {
      const c = await choose({
        title: t('updateTplTitle', { name: tpl.name }),
        text: changes.join('\n'),
        options: [{ label: t('keepTpl'), value: 'no' }, { label: t('updateTpl'), value: 'yes', primary: true }],
      });
      if (c === 'yes' && S.templates.includes(tpl)) applyTemplate(tpl, w);
    }, 900);
  }
  return session;
}
