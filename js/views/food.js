// Voeding: dagboek per dag met doelen, toevoegen via zoeken/scannen, eigen producten en vaste maaltijden.
import { S, putPhoto, deletePhoto } from '../store.js';
import { A, IN, CH, registerView, render, go, back, route } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, fmtNum, fmtBig, fmtDate, fmtDateLong, uid, parseNum, debounce, clone } from '../util.js';
import * as F from '../food.js';
import { navBar, notFound } from './shared.js';
import { columnChart } from '../charts.js';
import { openSheet, closeSheet, updateSheet, sheetEl, actionSheet, confirmDialog, promptText, toast, choose } from '../ui.js';
import { scanBarcode } from '../scanner.js';
import { IMG_ACCEPT } from '../device.js';
import { photoImg, forgetPhoto, resizeImage } from '../visual.js';
import { isCardio, sportOf, planText } from '../plan.js';

// Eigen eetmoment (bijv. Brunch) of een vast moment; onbekend moment = Tussendoor
const mealLabel = (m) => F.momentName(m) || t('meal_' + (F.MEALS.includes(m) ? m : 's'));
// Keuze van het eetmoment in een sheet: segmenten, of schuifbare chips als er meer dan vier zijn
function mealPick(cur, action) {
  const ids = F.mealIds();
  if (ids.length <= 4) return `<div class="seg small">${ids.map((m) => `<button class="${cur === m ? 'on' : ''}" data-a="${action}" data-m="${m}">${esc(mealLabel(m))}</button>`).join('')}</div>`;
  return `<div class="chips-scroll fd-meal-pick">${ids.map((m) => `<button class="fchip ${cur === m ? 'on' : ''}" data-a="${action}" data-m="${m}">${esc(mealLabel(m))}</button>`).join('')}</div>`;
}
const kcalTxt = (v) => fmtBig(v || 0);
const gTxt = (v) => fmtNum(Math.round((v || 0) * 10) / 10);
const unitOf = (x) => (x && x.unit === 'ml' ? 'ml' : 'g');
// Bron staat alleen onderaan (bronvermelding); bij een product alleen "Eigen product" of de NEVO-productgroep
const srcLabel = (f) => (f.src === 'own' ? t('foodOwn') : f.src === 'quick' ? t('foodQuick') : f.src === 'nevo' ? F.nevoGroup(F.groupOf(f)) : '');

// "150 gram" of "1 pot (150 g)" heeft het gewicht al in de naam
const hasWeight = (name) => /\d\s*(g|gr|gram|ml)\b/i.test(name);

const portionsTxt = (n) => t(n === 1 ? 'mlPortion1' : 'mlPortions', { n: fmtNum(n) });
// Hoeveelheid van een dagboekregel, bijv. "2 × 1 snee (70 g)", "150 g" of "2 porties"
function amountText(e) {
  if (e.src === 'meal') return portionsTxt(e.amt);
  if (e.src === 'quick') {
    const n = F.quickCount(e);
    if (e.por) return n === 1 ? e.por.name : `${fmtNum(n)} × ${e.por.name}`;
    return n === 1 ? '' : portionsTxt(n);
  }
  if (e.por) return `${fmtNum(e.amt)} × ${e.por.name}${hasWeight(e.por.name) && e.amt === 1 ? '' : ` (${gTxt(e.g)} ${unitOf(e)})`}`;
  return `${gTxt(e.g)} ${unitOf(e)}`;
}

// ---------- Plus en min bij een hoeveelheid (1.28.0) ----------
// Getalveld met een min- en plusknop; act = naam van de input-actie die het scherm bijwerkt
const stepper = ({ id, act, value, step, cls = '', label = '' }) => `<button type="button" class="icon-btn" data-a="numStep" data-for="${id}" data-step="${step}" data-d="-1" aria-label="−">${icon('minus')}</button>
      <input class="in ${cls}" id="${id}" data-in="${act}" inputmode="decimal" value="${fmtNum(value)}" autocomplete="off"${label ? ` aria-label="${esc(label)}"` : ''}>
      <button type="button" class="icon-btn" data-a="numStep" data-for="${id}" data-step="${step}" data-d="1" aria-label="+">${icon('plus')}</button>`;
// Naar het volgende veelvoud van de stap (1 → 1½ → 2, 85 g → 90 g). Min gaat niet lager dan één stap;
// een kleinere, zelf getypte waarde blijft dan staan.
function stepTo(cur, d, step) {
  const k = cur / step;
  if (d > 0) return Math.round((Math.floor(k + 1e-9) + 1) * step * 100) / 100;
  const next = Math.round((Math.ceil(k - 1e-9) - 1) * step * 100) / 100;
  return next >= step ? next : cur > 0 ? Math.min(cur, step) : step;
}
A.numStep = (el) => {
  const i = document.getElementById(el.dataset.for);
  if (!i) return;
  i.value = fmtNum(stepTo(Math.max(0, parseNum(i.value) || 0), +el.dataset.d, +el.dataset.step));
  i.dispatchEvent(new Event('input', { bubbles: true }));
};
const POR_STEP = 0.5;
const unitStep = (f) => (unitOf(f) === 'ml' ? 50 : 10);

// ---------- Foto's en icoontjes ----------
// Icoon en kleur per NEVO-productgroep (volgorde zoals in data/nevo.json)
const GROUP_ICON = ['potato', 'grain', 'carrot', 'food', 'egg', 'meat', 'fish', 'pea', 'bowl', 'leaf', 'nut', 'bread', 'cookie',
  'milk', 'leaf', 'cheese', 'drop', 'meat', 'bowl', 'candy', 'wine', 'glass', 'drop', 'food', 'jar', 'bowl'];
// a = bruin (graan, brood), g = groen, y = geel (zuivel, ei, vet), r = rood (vlees), b = blauw (vis, dranken),
// o = oranje (gerechten, sauzen), p = roze (zoet), v = paars (alcohol)
const GROUP_TONE = 'aaggyrbgogaaaygyyropvbooao';
const OFF_IMG = /^https:\/\/images\.openfoodfacts\.org\/images\/products\/[\w./-]+\.jpg$/;

// Miniatuur: eigen foto, anders de foto van Open Food Facts, anders een icoontje
function foodThumb(f, cls = '') {
  if (f.src === 'quick') return `<span class="fd-th t-o ${cls}">${icon('flame')}</span>`;
  if (f.src === 'meal') return F.hasMealPhoto(f.id) ? `<span class="fd-th photo own ${cls}">${photoImg(F.mealPhotoKey(f.id))}</span>` : `<span class="fd-th t-o ${cls}">${icon('bowl')}</span>`;
  if (F.hasOwnPhoto(f.id)) return `<span class="fd-th photo own ${cls}">${photoImg(F.photoKey(f.id))}</span>`;
  const g = F.groupOf(f);
  const ic = g != null ? GROUP_ICON[g] || 'food' : f.src === 'nevo' ? 'food' : 'box';
  const tone = g != null ? GROUP_TONE[g] || 'o' : 'n';
  const img = f.img && OFF_IMG.test(f.img)
    ? `<img src="${esc(f.img)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="" onerror="this.parentNode.classList.remove('photo');this.remove()">` : '';
  return `<span class="fd-th t-${tone} ${img ? 'photo' : ''} ${cls}">${icon(ic)}${img}</span>`;
}
const entryFood = (e) => (e.src === 'meal' ? { id: e.mealId, src: 'meal' } : (e.food && F.foodById(e.food)) || { id: e.food, src: e.src });
const nevoThumbFood = (r) => ({ id: 'nevo-' + r.code, src: 'nevo', group: r.group });
const hasAnyPhoto = (f) => F.hasOwnPhoto(f.id) || !!(f.img && OFF_IMG.test(f.img));
const photoField = (ctx) => `<input type="file" accept="${IMG_ACCEPT}" class="vh" data-ch="foodPhoto" data-ctx="${ctx}">`;

// ---------- Dagboek ----------
function ring(eaten, goal) {
  const R = 52;
  const C = 2 * Math.PI * R;
  const pct = goal ? Math.min(1, eaten / goal) : 0;
  const over = goal && eaten > goal;
  const left = Math.round(goal - eaten);
  return `<div class="fd-ring ${over ? 'over' : ''}">
    <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="${R}" class="fd-ring-bg"/>${pct > 0 ? `<circle cx="60" cy="60" r="${R}" class="fd-ring-fg" stroke-dasharray="${(C * pct).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"/>` : ''}</svg>
    <div class="fd-ring-c"><b>${kcalTxt(Math.abs(left))}</b><span>${over ? t('foodOver') : t('foodLeft')}</span></div>
  </div>`;
}
function macroBar(k, val, goal) {
  const pct = goal ? Math.min(100, (val / goal) * 100) : 0;
  return `<div class="fd-macro m-${k}"><div class="fd-macro-top"><span>${t('nut_' + k)}</span><b>${gTxt(Math.round(val))}<small> / ${fmtNum(goal)} g</small></b></div><div class="fd-bar"><i style="width:${pct.toFixed(1)}%"></i></div></div>`;
}

function weekCard(key) {
  const g = F.goals();
  const bars = [];
  let sumK = 0; let sumP = 0; let n = 0;
  // Vooruit geplande dagen tellen niet mee: de grafiek eindigt uiterlijk vandaag
  const end = key > F.todayKey() ? F.todayKey() : key;
  for (let i = 6; i >= 0; i--) {
    const k = F.shiftKey(end, -i);
    const s = F.sumDay(k);
    if (s.kcal) { sumK += s.kcal; sumP += s.p; n++; }
    const dg = F.dayGoals(k);
    bars.push({ label: new Date(F.keyTs(k)).toLocaleDateString(S.settings.lang === 'en' ? 'en-GB' : 'nl-NL', { weekday: 'narrow' }), value: Math.round(s.kcal), tip: `<b>${kcalTxt(s.kcal)} kcal</b><span>${esc(fmtDate(F.keyTs(k)))} · ${t('foodGoalShort')} ${kcalTxt(dg.kcal)}</span><span>${t('nut_p')}: ${gTxt(Math.round(s.p))} g</span>` });
  }
  if (!n) return '';
  return `<div class="card"><h3 class="card-h">${icon('chart', 'sm')} ${t('foodWeek')}</h3>
    ${columnChart({ bars, goal: g.kcal, allLabels: true, height: 150, yFmt: (v) => fmtBig(v) })}
    <p class="muted small center">${t('foodAvg', { kcal: kcalTxt(sumK / n), p: Math.round(sumP / n), n })}</p></div>`;
}

function mealCard(key, m, items) {
  const tot = F.sumItems(items);
  return `<div class="card fd-meal">
    <div class="fd-meal-h"><h3>${esc(mealLabel(m))}</h3>${items.length ? `<span class="muted small">${kcalTxt(tot.kcal)} kcal</span>` : ''}<button class="icon-btn" data-a="foodMealMenu" data-m="${m}" data-k="${key}" aria-label="${t('more')}">${icon('more')}</button></div>
    ${items.map((e) => `<button class="fd-row" data-a="foodEditEntry" data-id="${e.id}" data-k="${key}">${foodThumb(entryFood(e), 'sm')}<span class="fd-row-main"><b>${esc(F.entryName(e) || t('foodQuick'))}</b><small>${esc([e.brand, amountText(e)].filter(Boolean).join(' · '))}</small></span><span class="fd-row-kcal">${kcalTxt(e.n.kcal)}</span></button>`).join('')}
    <button class="fd-add" data-a="foodAdd" data-m="${m}" data-k="${key}">${icon('plus', 'sm')} ${t('foodAdd')}</button>
  </div>`;
}

export const attribution = () => `<p class="fd-attr">${t('foodAttr')}</p>`;

let backfillDone = false;

registerView('food', (keyParam) => {
  const key = /^\d{4}-\d{2}-\d{2}$/.test(keyParam || '') ? keyParam : F.todayKey();
  const today = F.todayKey();
  const day = F.getDay(key);
  const tot = F.sumItems(day.items);
  const g = F.dayGoals(key);
  const wos = F.dayWorkouts(key);
  const dayTitle = key === today ? t('today') : key === F.shiftKey(today, -1) ? t('yesterday') : key === F.shiftKey(today, 1) ? t('tomorrow') : fmtDate(F.keyTs(key));
  const planned = F.dayPlanned(key);
  const train = wos.length || (S.active && key === today)
    ? `<div class="fd-train">${icon(wos.length && wos.every(isCardio) ? sportOf(wos[0]) : 'dumbbell', 'sm')}<span>${t('foodTrainDay')}${wos.length ? ': ' + esc(wos.map((s) => s.name).join(', ')) : ''}</span>${g.extra ? `<b>+${kcalTxt(g.extra)} kcal</b>` : ''}</div>`
    : planned.length ? `<div class="fd-train">${icon('calendar', 'sm')}<span>${t('foodTrainPlanned')}: ${esc(planText(planned))}</span>${g.extra ? `<b>+${kcalTxt(g.extra)} kcal</b>` : ''}</div>` : '';
  const ids = F.mealIds();
  return `<header class="big-head"><h1>${t('tabFood')}</h1><div class="fd-head-r">${key !== today ? `<button class="link strong" data-a="foodToday">${t('foodTodayBtn')}</button>` : ''}<button class="icon-btn" data-a="foodMenu" aria-label="${t('more')}">${icon('more')}</button></div></header>
    <div class="fd-date">
      <button class="icon-btn" data-a="foodDay" data-k="${F.shiftKey(key, -1)}" aria-label="${t('foodPrevDay')}">${icon('chevL')}</button>
      <button class="fd-date-l" data-a="foodDatePick" data-k="${key}" aria-label="${t('foodPickDay')}"><b class="cap-first">${esc(dayTitle)} ${icon('chevD', 'xs')}</b><small class="cap-first">${esc(fmtDateLong(F.keyTs(key)))}${key > today ? ` · ${t('foodPlanned')}` : ''}</small></button>
      <button class="icon-btn" data-a="foodDay" data-k="${F.shiftKey(key, 1)}" aria-label="${t('foodNextDay')}">${icon('chevR')}</button>
    </div>
    <div class="card fd-sum">
      <div class="fd-sum-top">${ring(tot.kcal, g.kcal)}
        <div class="fd-sum-nums"><div><span class="muted small">${t('foodEaten')}</span><b>${kcalTxt(tot.kcal)}</b></div><div><span class="muted small">${t('foodGoalShort')}</span><b>${kcalTxt(g.kcal)}</b></div><button class="link small" data-a="foodGoals">${t('foodGoalsEdit')}</button></div>
      </div>
      <div class="fd-macros">${['p', 'c', 'f'].map((k) => macroBar(k, tot[k], g[k])).join('')}</div>
      ${train}
    </div>
    ${ids.map((m) => mealCard(key, m, F.mealItems(day.items, m, ids))).join('')}
    <button class="btn ghost btn-block fd-moment-add" data-a="foodMomentAdd">${icon('plus', 'sm')} ${t('foodMomentAdd')}</button>
    ${weekCard(key)}
    ${attribution()}`;
}, { tab: 'food', after: () => {
  // Foto's (en icoontjes) aanvullen voor producten die al in je lijst stonden
  if (backfillDone || !navigator.onLine) return;
  backfillDone = true;
  F.backfill().then((n) => { if (n && route.name === 'food') render(); }).catch(() => {});
} });

A.foodDay = (el) => go('food/' + el.dataset.k, true);
A.foodToday = () => go('food', true);

// ---------- Dag kiezen (ook vooruit: eten alvast plannen) ----------
let pickMonth = 0;
let pickKey = '';
function dayPickHTML() {
  const m = new Date(pickMonth);
  const y = m.getFullYear();
  const mo = m.getMonth();
  const offset = (new Date(y, mo, 1).getDay() + 6) % 7;
  const days = new Date(y, mo + 1, 0).getDate();
  const today = F.todayKey();
  const wd = t('weekdaysShort').split(',');
  let cells = '';
  for (let i = 0; i < offset; i++) cells += '<span></span>';
  for (let d = 1; d <= days; d++) {
    const k = F.dayKey(new Date(y, mo, d).getTime());
    const has = S.foodDays[k] && S.foodDays[k].items.length;
    cells += `<button class="cal-day ${has ? 'has' : ''} ${k === today ? 'today' : ''} ${k === pickKey ? 'sel' : ''}" data-a="foodPickDay" data-k="${k}">${d}</button>`;
  }
  const title = m.toLocaleDateString(S.settings.lang === 'en' ? 'en-GB' : 'nl-NL', { month: 'long', year: 'numeric' });
  return `<h3 class="sheet-title">${t('foodPickDay')}</h3>
    <div class="cal fd-cal"><div class="cal-head"><button class="icon-btn" data-a="foodPickNav" data-d="-1" aria-label="‹">${icon('chevL')}</button><b>${esc(title)}</b><button class="icon-btn" data-a="foodPickNav" data-d="1" aria-label="›">${icon('chevR')}</button></div>
    <div class="cal-grid">${wd.map((x) => `<span class="cal-wd">${x}</span>`).join('')}${cells}</div></div>
    <p class="muted small center">${t('foodPickHint')}</p>
    ${pickKey !== today ? `<button class="btn secondary btn-block" data-a="foodPickDay" data-k="${today}">${t('foodTodayBtn')}</button>` : ''}`;
}
A.foodDatePick = (el) => {
  pickKey = el.dataset.k || F.todayKey();
  const d = new Date(F.keyTs(pickKey));
  pickMonth = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  openSheet(dayPickHTML(), { cls: 'fd-pick' });
};
A.foodPickNav = (el) => {
  const m = new Date(pickMonth);
  pickMonth = new Date(m.getFullYear(), m.getMonth() + +el.dataset.d, 1).getTime();
  updateSheet(dayPickHTML());
};
A.foodPickDay = (el) => {
  closeSheet();
  go(el.dataset.k === F.todayKey() ? 'food' : 'food/' + el.dataset.k, true);
};

// ---------- Eigen eetmomenten ----------
// Plekken om een moment neer te zetten: bovenaan, of na een ander moment
function placeOptions(skipId, curAfter) {
  const list = F.moments().filter((x) => x.id !== skipId);
  return [
    { label: t('foodMomentTop'), value: '_top', icon: 'up', checked: curAfter === null },
    ...list.map((x) => ({ label: t('foodMomentAfter', { name: mealLabel(x.id) }), value: x.id, icon: 'down', checked: curAfter === x.id })),
  ];
}
const nameTaken = (name, skipId) => F.mealIds().some((id) => id !== skipId && mealLabel(id).trim().toLowerCase() === name.trim().toLowerCase());

// afterId: undefined = vragen waar het moment komt, null = bovenaan
async function addMomentFlow(afterId) {
  const name = (await promptText({ title: t('foodMomentNew'), text: t('foodMomentNewText'), placeholder: t('foodMomentPh') }) || '').trim();
  if (!name) return;
  if (nameTaken(name)) { toast(t('foodMomentExists', { name }), 'warn'); return; }
  if (afterId === undefined) {
    const v = await actionSheet({ title: t('foodMomentWhere'), sub: name, options: placeOptions(null, undefined) });
    if (!v) return;
    afterId = v === '_top' ? null : v;
  }
  F.addMoment(name, afterId);
  render();
  toast(t('foodMomentAdded', { name }), 'check');
}
A.foodMomentAdd = () => addMomentFlow(undefined);

async function renameMomentFlow(m) {
  const name = (await promptText({ title: t('rename'), value: mealLabel(m) }) || '').trim();
  if (!name || name === mealLabel(m)) return;
  if (nameTaken(name, m)) { toast(t('foodMomentExists', { name }), 'warn'); return; }
  F.renameMoment(m, name);
  render();
}
async function moveMomentFlow(m) {
  const ids = F.mealIds();
  const i = ids.indexOf(m);
  const v = await actionSheet({ title: t('foodMomentMove'), sub: mealLabel(m), options: placeOptions(m, i > 0 ? ids[i - 1] : null) });
  if (!v) return;
  F.moveMoment(m, v === '_top' ? null : v);
  render();
}
async function deleteMomentFlow(m) {
  const n = F.momentCount(m);
  const ok = await confirmDialog({ title: t('foodMomentDeleteQ', { name: mealLabel(m) }), text: n ? t(n === 1 ? 'foodMomentDeleteText1' : 'foodMomentDeleteText', { n }) : '', ok: t('delete'), danger: true });
  if (!ok) return;
  F.deleteMoment(m);
  render();
}

// ---------- Menu's ----------
A.foodMenu = async () => {
  const v = await actionSheet({
    title: t('tabFood'),
    options: [
      { label: t('foodGoals'), value: 'goals', icon: 'sliders' },
      { label: t('foodNewOwn'), value: 'own', icon: 'plus' },
      { label: t('foodMyProducts'), value: 'mine', icon: 'list' },
      { label: t('foodAbout'), value: 'about', icon: 'info' },
    ],
  });
  if (v === 'goals') openGoals();
  else if (v === 'own') openProductForm(null, {});
  else if (v === 'mine') { add.key = null; go(`foodadd/${route.params[0] || F.todayKey()}/${F.mealNow()}/mine`); }
  else if (v === 'about') {
    openSheet(`<h3 class="sheet-title">${t('foodAbout')}</h3><div class="fd-about">${t('foodAboutText')}</div>${attribution()}
      <button class="btn secondary btn-block" data-a="closeSheet">${t('close')}</button>`);
  }
};

A.foodMealMenu = async (el) => {
  const m = el.dataset.m;
  const key = el.dataset.k;
  const today = F.todayKey();
  const day = F.getDay(key);
  const items = F.mealItems(day.items, m);
  const prevKey = F.shiftKey(key, -1);
  const prevItems = F.mealItems(F.getDay(prevKey).items, m);
  const nextKey = F.shiftKey(key, 1);
  const custom = F.isCustomMeal(m);
  const opts = [];
  if (prevItems.length) opts.push({ label: t('foodCopyPrev'), value: 'prev', icon: 'copy' });
  if (items.length) {
    if (key !== today) opts.push({ label: t('foodCopyToday'), value: 'today', icon: 'copy' });
    // Alvast voor de volgende dag (bijv. lunch voor morgen klaarzetten)
    if (nextKey !== today) {
      const lbl = nextKey === F.shiftKey(today, 1) ? t('foodCopyTomorrow') : t('foodCopyTo', { day: fmtDate(F.keyTs(nextKey)) });
      opts.push({ label: lbl, value: 'next', icon: 'copy' });
    }
    opts.push({ label: t('foodSaveMeal'), value: 'save', icon: 'note' });
  }
  opts.push({ label: t('foodMomentAddAfter'), value: 'addAfter', icon: 'plus' });
  if (custom) {
    opts.push({ label: t('rename'), value: 'ren', icon: 'note' });
    opts.push({ label: t('foodMomentMove'), value: 'move', icon: 'swap' });
  }
  if (items.length) opts.push({ label: t('foodClearMeal'), value: 'clear', icon: 'trash', danger: true });
  if (custom) opts.push({ label: t('foodMomentDelete'), value: 'del', icon: 'trash', danger: true });
  const v = await actionSheet({ title: mealLabel(m), sub: fmtDateLong(F.keyTs(key)), options: opts });
  const copyTo = (k, list) => {
    const d = F.getDay(k);
    list.forEach((e) => d.items.push({ ...clone(e), id: uid(), meal: m, t: Date.now() }));
    F.saveDay(d);
  };
  const view = (k) => ({ label: t('foodView'), fn: () => go(k === today ? 'food' : 'food/' + k, true) });
  if (v === 'prev') { copyTo(key, prevItems); toast(t('foodCopied', { n: prevItems.length }), 'check'); render(); }
  else if (v === 'today') { copyTo(today, items); toast(t('foodCopied', { n: items.length }), 'check', view(today)); }
  else if (v === 'next') { copyTo(nextKey, items); toast(t('foodCopied', { n: items.length }), 'check', view(nextKey)); }
  else if (v === 'addAfter') addMomentFlow(m);
  else if (v === 'ren') renameMomentFlow(m);
  else if (v === 'move') moveMomentFlow(m);
  else if (v === 'del') deleteMomentFlow(m);
  else if (v === 'save') {
    const name = await promptText({ title: t('foodSaveMeal'), text: t('foodSaveMealText'), value: mealLabel(m) });
    if (!name) return;
    // Een maaltijd in het eetmoment telt mee met zijn ingrediënten
    F.saveMeal({ id: uid(), name, serves: 1, items: F.flattenEntries(items).map((e) => ({ ...clone(e), id: uid() })) });
    toast(t('foodMealSaved'), 'check');
  } else if (v === 'clear') {
    const ok = await confirmDialog({ title: t('foodClearMealQ', { meal: mealLabel(m) }), ok: t('delete'), danger: true });
    if (!ok) return;
    const gone = new Set(items.map((e) => e.id));
    day.items = day.items.filter((e) => !gone.has(e.id));
    F.saveDay(day);
    render();
  }
};

// ---------- Toevoegen ----------
let add = { q: '', seg: 'recent', results: null, online: null, busy: false, err: null, added: 0 };
const MIN_ONLINE = 3; // minimaal aantal tekens voordat er vanzelf online gezocht wordt
let nevoReady = false;

function resRow(x) {
  if (x.nevo) {
    const r = x.nevo;
    return `<button class="fd-res" data-a="foodPickNevo" data-code="${r.code}">${foodThumb(nevoThumbFood(r))}<span class="fd-row-main"><b>${esc(S.settings.lang === 'en' ? r.en : r.nl)}</b><small>${esc(F.nevoGroup(r.group))}</small></span><span class="fd-res-k">${kcalTxt(r.n.kcal)}<small>/100 ${unitOf(r)}</small></span></button>`;
  }
  const f = x.food;
  const sub = [f.brand, f.fav ? '★' : '', srcLabel(f)].filter(Boolean).join(' · ');
  return `<button class="fd-res" data-a="foodPick" data-fid="${esc(f.id)}">${foodThumb(f)}<span class="fd-row-main"><b>${esc(F.foodName(f))}</b><small>${esc(sub)}</small></span><span class="fd-res-k">${f.n.kcal == null ? '?' : kcalTxt(f.n.kcal)}<small>/100 ${unitOf(f)}</small></span></button>`;
}
const onlineRow = (f, i) => `<button class="fd-res" data-a="foodPickOnline" data-i="${i}">${foodThumb(F.foodById(f.id) || f)}<span class="fd-row-main"><b>${esc(f.name)}</b><small>${esc(f.brand || '')}</small></span><span class="fd-res-k">${kcalTxt(f.n.kcal)}<small>/100 ${unitOf(f)}</small></span></button>`;

function addListHTML(key, m) {
  if (add.q.trim()) {
    const local = add.results;
    let h = '';
    if (local === null) h = `<p class="muted center pad">${t('loading')}</p>`;
    else if (local.length) h = `<div class="list-card">${local.map(resRow).join('')}</div>`;
    else h = `<p class="muted center small pad">${t('foodNoLocal')}</p>`;
    if (add.online) {
      h += `<div class="section-head"><h2>${t('foodOnline')}</h2></div>`;
      h += add.online.length ? `<div class="list-card">${add.online.map(onlineRow).join('')}</div>` : `<p class="muted center small pad">${t('foodNoOnline')}</p>`;
    } else if (add.err) {
      // Geen internet of Open Food Facts reageert niet: lokale resultaten blijven gewoon staan
      h += `<div class="fd-online-msg"><span>${icon(add.err === 'net' ? 'cloud' : 'warn', 'sm')} ${t(add.err === 'net' ? 'foodNoNet' : 'foodOnlineFail')}</span>
        <button class="btn secondary" data-a="foodSearchOnline">${icon('refresh', 'sm')} ${t('retry')}</button></div>`;
    } else if (add.busy || add.q.trim().length >= MIN_ONLINE) {
      h += `<p class="fd-online-wait">${icon('globe', 'sm')} ${t('foodSearching')}</p>`;
    }
    h += `<button class="btn ghost btn-block" data-a="foodOwnNew">${icon('plus', 'sm')} ${t('foodNewOwnNamed', { q: esc(add.q.trim()) })}</button>`;
    return h;
  }
  // Ingrediënt zoeken voor een maaltijd: geen tab Maaltijden
  const segs = [['recent', t('foodRecent')], ['fav', t('foodFavs')], ['mine', t('foodMine')], ...(add.ing ? [] : [['meals', t('foodMeals')]])];
  let list = '';
  if (add.seg === 'meals' && !add.ing) {
    list = S.meals.length
      ? `<div class="list-card">${S.meals.map((ml) => {
        const sv = F.mealServes(ml);
        const k = F.mealTotals(ml, 1).kcal;
        const sub = [sv !== 1 ? t('mlRecipeFor', { n: fmtNum(sv) }) : '', ml.items.map((e) => F.entryName(e) || t('foodQuick')).join(', ')].filter(Boolean).join(' · ');
        return `<div class="fd-res"><button class="fd-ml-pick" data-a="foodAddMeal" data-id="${ml.id}">${foodThumb({ src: 'meal', id: ml.id })}<span class="fd-row-main"><b>${esc(ml.name)}</b><small>${esc(sub)}</small></span></button><span class="fd-res-k">${kcalTxt(k)}<small>${t('mlKcalPor')}</small></span><button class="icon-btn" data-a="foodMealEdit" data-id="${ml.id}" aria-label="${t('more')}">${icon('more')}</button></div>`;
      }).join('')}</div>`
      : `<p class="muted center small pad">${t('foodNoMeals')}</p>`;
    list += `<button class="btn secondary btn-block" data-a="mlNew">${icon('plus', 'sm')} ${t('mlNew')}</button>`;
  } else {
    const foods = add.seg === 'fav' ? F.favFoods() : add.seg === 'mine' ? F.ownFoods() : F.recentFoods().slice(0, 40);
    list = foods.length ? `<div class="list-card">${foods.map((f) => resRow({ food: f })).join('')}</div>`
      : `<p class="muted center small pad">${t(add.seg === 'fav' ? 'foodNoFavs' : add.seg === 'mine' ? 'foodNoMine' : 'foodNoRecent')}</p>`;
    if (add.seg === 'mine') list += `<button class="btn secondary btn-block" data-a="foodOwnNew">${icon('plus', 'sm')} ${t('foodNewOwn')}</button>`;
  }
  return `<div class="seg">${segs.map(([k, l]) => `<button class="${add.seg === k ? 'on' : ''}" data-a="foodSeg" data-s="${k}">${l}</button>`).join('')}</div>${list}`;
}

const freshAdd = (key, m, seg, ing = null) => ({ key, m, ing, q: '', seg: seg || (F.recentFoods().length ? 'recent' : 'mine'), results: null, online: null, busy: false, added: 0 });
function addScreenHTML(nav) {
  return `${nav}
    <div class="fd-add-top">
      <div class="search"><span>${icon('search')}</span><input id="fd-q" data-in="foodQ" value="${esc(add.q)}" placeholder="${t('foodSearchPh')}" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false"></div>
      <div class="fd-add-btns"><button class="btn primary" data-a="foodScan">${icon('camera', 'sm')} ${t('foodScan')}</button><button class="btn secondary" data-a="foodQuickAdd">${icon('flame', 'sm')} ${t('foodQuick')}</button></div>
    </div>
    <div id="fd-list">${addListHTML(add.key, add.m)}</div>
    ${attribution()}`;
}
const isAddRoute = () => route.name === 'foodadd' || route.name === 'mealing';
const addAfter = () => {
  const q = document.getElementById('fd-q');
  if (q) q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); q.blur(); A.foodSearchOnline(); } });
  // NEVO alvast laden: eerste zoekopdracht is dan meteen klaar en bewaarde basisproducten tonen hun productgroep
  if (!nevoReady) F.loadNevo().then(() => { nevoReady = true; if (isAddRoute() && !add.q.trim()) refreshList(); }).catch(() => {});
};

registerView('foodadd', (key, m, seg) => {
  key = /^\d{4}-\d{2}-\d{2}$/.test(key || '') ? key : F.todayKey();
  m = F.mealIds().includes(m) ? m : F.mealNow();
  if (add.ing || add.key !== key || add.m !== m) add = freshAdd(key, m, seg);
  return addScreenHTML(navBar({ title: t('foodAddTo', { meal: mealLabel(m) }), backTo: 'food/' + key, right: add.added ? `<button class="link strong" data-a="back" data-to="food/${key}">${t('done')}</button>` : '' }));
}, { tab: 'food', noTabs: true, after: addAfter });

// Ingrediënt zoeken voor de maaltijd die je aan het maken bent
registerView('mealing', (id) => {
  if (!draft || draft.id !== id) return notFound();
  if (add.ing !== id) add = freshAdd(draft.key, draft.m, null, id);
  return addScreenHTML(navBar({ title: t('mlAddIng'), backTo: 'mealedit/' + id }));
}, { tab: 'food', noTabs: true, after: addAfter });

const refreshList = () => { const l = document.getElementById('fd-list'); if (l) l.innerHTML = addListHTML(add.key, add.m); };
const runLocal = debounce(async () => {
  const q = add.q;
  const r = await F.searchLocal(q);
  if (q !== add.q) return;
  add.results = r;
  refreshList();
}, 160);

// ---------- Online zoeken (automatisch na een pauze in het typen) ----------
const onlineCache = new Map(); // zoekterm → resultaten (deze sessie)
const cacheKey = (q) => q.trim().toLowerCase().replace(/\s+/g, ' ');
let onlineCtl = null;

async function searchOnline(manual) {
  const q = add.q.trim();
  if (route.name !== 'foodadd' || !q || (!manual && q.length < MIN_ONLINE)) return;
  const k = cacheKey(q);
  if (onlineCache.has(k)) { add.online = onlineCache.get(k); add.err = null; add.busy = false; refreshList(); return; }
  if (onlineCtl) onlineCtl.abort();
  if (!navigator.onLine) { add.err = 'net'; add.busy = false; refreshList(); return; }
  const ctl = new AbortController();
  onlineCtl = ctl;
  add.busy = true;
  add.err = null;
  refreshList();
  try {
    const r = await F.offSearch(q, ctl.signal);
    onlineCache.set(k, r);
    if (onlineCache.size > 40) onlineCache.delete(onlineCache.keys().next().value);
    if (cacheKey(add.q) === k) add.online = r;
  } catch (e) {
    if (e.name === 'AbortError') return; // er loopt al een nieuwere zoekopdracht
    if (cacheKey(add.q) === k) add.err = navigator.onLine ? 'fail' : 'net';
  }
  if (onlineCtl === ctl) { onlineCtl = null; add.busy = false; }
  refreshList();
}
const runOnline = debounce(() => searchOnline(false), 800);

IN.foodQ = (el) => {
  add.q = el.value;
  const q = add.q.trim();
  add.results = q ? null : add.results;
  add.err = null;
  add.online = onlineCache.get(cacheKey(q)) || null;
  // Oude zoekopdracht is niet meer nodig
  if (onlineCtl) { onlineCtl.abort(); onlineCtl = null; }
  add.busy = false;
  if (q) runLocal();
  if (q.length >= MIN_ONLINE && !add.online) runOnline();
  refreshList();
};
A.foodSeg = (el) => { add.seg = el.dataset.s; refreshList(); };
A.foodAdd = (el) => { add.key = null; go(`foodadd/${el.dataset.k}/${el.dataset.m}`); };

// Enter of "Opnieuw proberen": meteen zoeken (ook bij minder dan 3 tekens)
A.foodSearchOnline = () => searchOnline(true);

// Waar een gekozen product heen gaat: je dagboek, of (ing) de maaltijd die je aan het maken bent
const addCtx = () => ({ key: add.key || F.todayKey(), meal: add.m || F.mealNow(), ing: add.ing || null });
A.foodPick = (el) => { const f = F.foodById(el.dataset.fid); if (f) openAmount(f, addCtx()); };
A.foodPickNevo = async (el) => {
  const rows = await F.loadNevo();
  const r = rows.find((x) => String(x.code) === el.dataset.code);
  if (r) openAmount(F.foodById('nevo-' + r.code) || F.nevoFood(r), addCtx());
};
A.foodPickOnline = (el) => {
  const f = add.online && add.online[+el.dataset.i];
  if (!f) return;
  const own = F.foodById(f.id);
  // Opgeslagen product zonder foto: neem de foto uit het zoekresultaat over
  if (own && !own.img && f.img) { own.img = f.img; F.upsertFood(own); }
  openAmount(own || f, addCtx());
};

// ---------- Maaltijd toevoegen: kies het aantal porties ----------
// ma.src = de maaltijd (S.meals) of, bij aanpassen, de dagboekregel; alles wordt naar het aantal porties omgerekend
let ma = null;
function partsHTML(parts) {
  return parts.map((p) => {
    const amt = amountText(p);
    return `<div class="ml-part"><span>${esc(F.entryName(p) || t('foodQuick'))}</span><b>${esc(amt || `${kcalTxt(p.n.kcal)} kcal`)}</b></div>`;
  }).join('');
}
function maTotalsHTML() {
  const n = F.mealTotals(ma.src, ma.amt || 0);
  return `<div class="fd-tot-k"><b>${kcalTxt(n.kcal)}</b> kcal</div>
    <div class="fd-tot-m"><span class="m-p">${t('nut_p')} <b>${gTxt(n.p)}</b> g</span><span class="m-c">${t('nut_c')} <b>${gTxt(n.c)}</b> g</span><span class="m-f">${t('nut_f')} <b>${gTxt(n.f)}</b> g</span></div>`;
}
function maHTML() {
  const src = ma.src;
  const ml = F.mealById(src.src === 'meal' ? src.mealId : src.id);
  const sv = src.src === 'meal' ? null : F.mealServes(src);
  return `<div class="fd-am-head">${foodThumb({ src: 'meal', id: src.src === 'meal' ? src.mealId : src.id }, 'lg')}<div><h3 class="sheet-title">${esc(src.name)}</h3>
      <div class="muted small">${sv && sv !== 1 ? t('mlRecipeFor', { n: fmtNum(sv) }) : t('foodMeal')}</div></div></div>
    <div class="ml-step">
      ${stepper({ id: 'ma-amt', act: 'maAmt', value: ma.amt, step: POR_STEP, cls: 'fd-am-in' })}
      <span class="ml-step-l" id="ma-unit">${t(ma.amt === 1 ? 'mlPortionWord1' : 'mlPortionWord')}</span>
    </div>
    <div class="fd-tot" id="ma-tot">${maTotalsHTML()}</div>
    <p class="field-l">${t('mlIngredients')}</p>
    <div class="ml-parts" id="ma-parts">${partsHTML(F.mealParts(src, ma.amt || 0))}</div>
    ${mealPick(ma.meal, 'maMeal')}
    <div class="fd-am-btns">
      <button class="btn primary btn-block" data-a="maSave">${ma.entry ? t('save') : t('foodAdd')}</button>
      ${ma.entry ? `<button class="btn ghost danger btn-block" data-a="maDel">${t('delete')}</button>` : ''}
      ${ml && !ma.entry ? `<button class="link small" data-a="mlEdit" data-id="${ml.id}">${t('mlEdit')}</button>` : ''}
    </div>`;
}
function openMealAmount(src, { key, meal, entry }) {
  ma = { src, key, meal, entry: entry || null, amt: entry ? entry.amt : (src.last > 0 ? src.last : 1) };
  openSheet(maHTML(), { cls: 'fd-am' });
}
function maRefresh() {
  const tot = document.getElementById('ma-tot');
  if (tot) tot.innerHTML = maTotalsHTML();
  const parts = document.getElementById('ma-parts');
  if (parts) parts.innerHTML = partsHTML(F.mealParts(ma.src, ma.amt || 0));
  const u = document.getElementById('ma-unit');
  if (u) u.textContent = t(ma.amt === 1 ? 'mlPortionWord1' : 'mlPortionWord');
}
IN.maAmt = (el) => { ma.amt = parseNum(el.value) || 0; maRefresh(); };
A.maMeal = (el) => {
  ma.meal = el.dataset.m;
  sheetEl().querySelectorAll('[data-a="maMeal"]').forEach((b) => b.classList.toggle('on', b.dataset.m === ma.meal));
};
A.maSave = () => {
  if (!ma.amt || ma.amt <= 0) { const i = document.getElementById('ma-amt'); if (i) i.focus(); return; }
  const day = F.getDay(ma.key);
  const e = F.mealEntry(ma.src, ma.amt, ma.meal);
  if (ma.entry) {
    e.id = ma.entry.id;
    e.t = ma.entry.t;
    const i = day.items.findIndex((x) => x.id === e.id);
    if (i >= 0) day.items[i] = e; else day.items.push(e);
  } else day.items.push(e);
  F.saveDay(day);
  // Onthouden voor de volgende keer
  const ml = F.mealById(e.mealId);
  if (ml && !ma.entry) F.saveMeal({ ...ml, used: Date.now(), last: ma.amt });
  const editing = !!ma.entry;
  closeSheet();
  if (route.name === 'foodadd' && !editing) added(t('foodAddedMeal', { name: e.name }));
  else render();
};
A.maDel = () => {
  const key = ma.key;
  const day = F.getDay(key);
  const old = day.items.find((x) => x.id === ma.entry.id);
  day.items = day.items.filter((x) => x.id !== ma.entry.id);
  F.saveDay(day);
  closeSheet();
  render();
  if (old) toast(t('foodDeleted'), 'trash', { label: t('undo'), fn: () => { const d = F.getDay(key); d.items.push(old); d.items.sort((a, b) => a.t - b.t); F.saveDay(d); render(); } });
};
A.foodAddMeal = (el) => {
  const ml = F.mealById(el.dataset.id);
  if (ml) openMealAmount(ml, { key: add.key, meal: add.m });
};
A.foodMealEdit = async (el) => {
  const ml = F.mealById(el.dataset.id);
  if (!ml) return;
  const v = await actionSheet({ title: ml.name, options: [{ label: t('mlEdit'), value: 'edit', icon: 'note' }, { label: t('delete'), value: 'del', icon: 'trash', danger: true }] });
  if (v === 'edit') openEditor(ml);
  else if (v === 'del') {
    const ok = await confirmDialog({ title: t('foodDeleteMealQ'), text: ml.name, ok: t('delete'), danger: true });
    if (ok) { forgetPhoto(F.mealPhotoKey(ml.id)); F.deleteMeal(ml.id); refreshList(); }
  }
};

// ---------- Maaltijd maken of aanpassen ----------
// draft = kopie van de maaltijd waar je mee bezig bent; pas bij Opslaan komt hij in S.meals.
// draft.photo = gekozen foto ({ blob, url }) of { del: true }; ook die wordt pas bij Opslaan bewaard of gewist.
let draft = null;
function dropDraft() {
  if (draft && draft.photo && draft.photo.url) URL.revokeObjectURL(draft.photo.url);
  draft = null;
}
function openEditor(ml) {
  const key = add.key || F.todayKey();
  const m = add.m || F.mealNow();
  dropDraft();
  draft = ml
    ? { ...clone(ml), serves: F.mealServes(ml), isNew: false, key, m, dirty: false }
    : { id: uid(), name: '', serves: 1, items: [], isNew: true, key, m, dirty: false };
  // Terug na opslaan: naar de lijst met maaltijden
  if (route.name === 'foodadd') history.replaceState(null, '', `#/foodadd/${key}/${m}/meals`);
  closeSheet();
  go('mealedit/' + draft.id);
}
A.mlNew = () => openEditor(null);
A.mlEdit = (el) => { const ml = F.mealById(el.dataset.id); if (ml) openEditor(ml); };

function draftSumHTML() {
  const sv = draft.serves > 0 ? draft.serves : 1;
  const per = F.mealTotals({ ...draft, serves: sv }, 1);
  const line = (n) => `<b>${kcalTxt(n.kcal)} kcal</b><span class="m-p">${t('nut_p')} ${gTxt(n.p)} g</span><span class="m-c">${t('nut_c')} ${gTxt(n.c)} g</span><span class="m-f">${t('nut_f')} ${gTxt(n.f)} g</span>`;
  return `<div class="ml-sum-row"><span class="muted small">${t('mlPerPortion')}</span><div>${line(per)}</div></div>
    ${sv !== 1 ? `<div class="ml-sum-row"><span class="muted small">${t('mlWhole', { n: fmtNum(sv) })}</span><div>${line(F.mealTotals({ ...draft, serves: sv }, sv))}</div></div>` : ''}`;
}
// Foto van de maaltijd: toevoegen, vervangen of weghalen
const draftHasPhoto = () => (draft.photo ? !!draft.photo.blob : F.hasMealPhoto(draft.id));
function mlPhotoHTML() {
  const has = draftHasPhoto();
  const thumb = draft.photo && draft.photo.url ? `<span class="fd-th photo own lg"><img src="${draft.photo.url}" alt=""></span>`
    : foodThumb({ src: 'meal', id: has ? draft.id : null }, 'lg');
  return `<div class="pf-photo" id="ml-photo">${thumb}<div class="pf-photo-btns">
      <label class="btn secondary">${icon('camera', 'sm')} ${t(has ? 'changePhoto' : 'addPhoto')}<input type="file" accept="${IMG_ACCEPT}" class="vh" data-ch="mlPhoto"></label>
      ${has ? `<button class="btn danger-ghost" data-a="mlPhotoDel">${icon('trash', 'sm')} ${t('deletePhoto')}</button>` : ''}
    </div></div>`;
}
function setDraftPhoto(photo) {
  if (draft.photo && draft.photo.url) URL.revokeObjectURL(draft.photo.url);
  draft.photo = photo;
  draft.dirty = true;
  const row = document.getElementById('ml-photo');
  if (row) row.outerHTML = mlPhotoHTML();
}
CH.mlPhoto = async (el) => {
  const file = el.files && el.files[0];
  const d = draft;
  el.value = '';
  if (!file || !d) return;
  try {
    const blob = await resizeImage(file, 800);
    if (!blob) throw new Error('resize');
    if (draft === d) setDraftPhoto({ blob, url: URL.createObjectURL(blob) });
  } catch (e) {
    console.error(e);
    toast(t('photoFailed'));
  }
};
A.mlPhotoDel = () => setDraftPhoto({ del: true });
async function saveDraftPhoto({ id, photo }) {
  if (!photo) return;
  const key = F.mealPhotoKey(id);
  if (!photo.blob && !F.hasMealPhoto(id)) return;
  forgetPhoto(key);
  if (photo.blob) await putPhoto(key, photo.blob); else await deletePhoto(key);
}

registerView('mealedit', (id) => {
  if (!draft || draft.id !== id) return notFound();
  const rows = draft.items.map((e) => `<button class="fd-row" data-a="mlIng" data-id="${e.id}">${foodThumb(entryFood(e), 'sm')}<span class="fd-row-main"><b>${esc(F.entryName(e) || t('foodQuick'))}</b><small>${esc([e.brand, amountText(e)].filter(Boolean).join(' · '))}</small></span><span class="fd-row-kcal">${kcalTxt(e.n.kcal)}</span></button>`).join('');
  return `<div class="nav"><div class="nav-l"><button class="nav-back" data-a="mlCancel">${icon('chevL')}<span>${t('back')}</span></button></div><div class="nav-title">${esc(t(draft.isNew ? 'mlNew' : 'mlEdit'))}</div><div class="nav-r"><button class="link strong" data-a="mlSave">${t('save')}</button></div></div>
    <div class="card">
      ${mlPhotoHTML()}
      <label class="field"><span>${t('foodName')}</span><input id="ml-name" data-in="mlName" value="${esc(draft.name)}" placeholder="${t('mlNamePh')}" autocomplete="off"></label>
      <div class="field ml-serves"><span>${t('mlServes')}</span><div class="ml-step">${stepper({ id: 'ml-serves', act: 'mlServes', value: draft.serves, step: 1, label: t('mlServes') })}</div></div>
      <p class="muted small">${t('mlServesHint')}</p>
    </div>
    <div class="card fd-meal">
      <div class="fd-meal-h"><h3>${t('mlIngredients')}</h3></div>
      ${rows || `<p class="muted small ml-empty">${t('mlNoIng')}</p>`}
      <button class="fd-add" data-a="mlAddIng">${icon('plus', 'sm')} ${t('mlAddIng')}</button>
    </div>
    ${draft.items.length ? `<div class="card ml-sum" id="ml-sum">${draftSumHTML()}</div>` : ''}
    <button class="btn primary btn-block" data-a="mlSave">${t('save')}</button>
    ${draft.isNew ? '' : `<button class="btn ghost danger btn-block" data-a="mlDel">${t('mlDelete')}</button>`}`;
}, { tab: 'food', noTabs: true });

IN.mlName = (el) => { draft.name = el.value; draft.dirty = true; };
IN.mlServes = (el) => {
  draft.serves = parseNum(el.value) || 0;
  draft.dirty = true;
  const s = document.getElementById('ml-sum');
  if (s) s.innerHTML = draftSumHTML();
};
A.mlAddIng = () => go('mealing/' + draft.id);
A.mlIng = (el) => {
  const e = draft.items.find((x) => x.id === el.dataset.id);
  if (!e) return;
  if (e.src === 'quick' || !e.food) { openQuick(null, null, e, draft.id); return; }
  openAmount(entryToFood(e), { key: draft.key, meal: draft.m, entry: e, ing: draft.id });
};
A.mlSave = async () => {
  if (!draft || draft.saving) return;
  const name = (draft.name || '').trim();
  if (!name) { const i = document.getElementById('ml-name'); if (i) i.focus(); toast(t('mlNeedName'), 'warn'); return; }
  if (!draft.items.length) { toast(t('mlNeedIng'), 'warn'); return; }
  if (!(draft.serves > 0)) { const i = document.getElementById('ml-serves'); if (i) i.focus(); return; }
  const old = F.mealById(draft.id);
  const { isNew, key, m, dirty, photo, saving, ...ml } = draft; // eslint-disable-line no-unused-vars
  F.saveMeal({ ...(old || {}), ...ml, name, serves: draft.serves });
  draft.saving = true; // niet twee keer opslaan als je nog eens tikt
  let photoOk = true;
  try { await saveDraftPhoto(draft); } catch (e) { console.error(e); photoOk = false; }
  dropDraft();
  if (photoOk) toast(t('foodMealSaved'), 'check'); else toast(t('photoFailed'), 'warn');
  back(`foodadd/${key}/${m}/meals`);
};
A.mlCancel = async () => {
  if (draft && draft.saving) return;
  if (draft && draft.dirty) {
    const ok = await confirmDialog({ title: t('mlDiscardQ'), ok: t('mlDiscard'), danger: true });
    if (!ok) return;
  }
  const to = draft ? `foodadd/${draft.key}/${draft.m}/meals` : 'food';
  dropDraft();
  back(to);
};
A.mlDel = async () => {
  const ok = await confirmDialog({ title: t('foodDeleteMealQ'), text: draft.name, ok: t('delete'), danger: true });
  if (!ok) return;
  const to = `foodadd/${draft.key}/${draft.m}/meals`;
  forgetPhoto(F.mealPhotoKey(draft.id));
  F.deleteMeal(draft.id);
  dropDraft();
  back(to);
};
// Ingrediënt in de maaltijd zetten (nieuw of aangepast); vanuit het zoekscherm terug naar de maaltijd
function putIngredient(e, editing) {
  if (!draft) return;
  const i = draft.items.findIndex((x) => x.id === e.id);
  if (i >= 0) draft.items[i] = e; else draft.items.push(e);
  draft.dirty = true;
  closeSheet();
  if (route.name === 'mealing' && !editing) { toast(t('mlIngAdded', { name: F.entryName(e) || t('foodQuick') }), 'check'); back('mealedit/' + draft.id); } else render();
}
function dropIngredient(id) {
  if (!draft) return;
  draft.items = draft.items.filter((x) => x.id !== id);
  draft.dirty = true;
  closeSheet();
  render();
}

function added(msg) {
  add.added++;
  toast(msg, 'check');
  render();
}

// ---------- Scannen ----------
async function findByCode(code) {
  const own = F.foodByCode(code);
  if (own) return own;
  toast(t('foodLooking'), 'search');
  return F.offLookup(code);
}
A.foodScan = async () => {
  let code = await scanBarcode();
  if (code === 'manual') {
    code = await promptText({ title: t('scanManual'), text: t('scanManualText'), inputmode: 'numeric', placeholder: '8710…' });
    code = code ? code.replace(/\D/g, '') : '';
  }
  if (!code) return;
  let f = null;
  try { f = await findByCode(code); } catch (e) { toast(t('foodOffline'), 'warn'); return; }
  if (f && f.name && f.n.kcal != null) { openAmount(f, addCtx()); return; }
  // Niet gevonden of onvolledig: zelf invullen (de barcode wordt onthouden)
  const c = await choose({
    title: f ? t('foodIncomplete') : t('foodNotFound'),
    text: t('foodNotFoundText', { code }),
    options: [{ label: t('cancel'), value: null }, { label: t('foodFillIn'), value: 'own', primary: true }],
  });
  if (c === 'own') openProductForm(f ? { ...f, src: f.src === 'off' ? 'off' : 'own' } : null, { ...addCtx(), code, then: 'amount' });
};

// ---------- Hoeveelheid (toevoegen of aanpassen) ----------
let am = null;

function amountTotals() {
  const por = am.por >= 0 ? am.food.portions[am.por] : null;
  const amt = am.amt || 0;
  const g = por ? amt * por.g : amt;
  return { g, n: F.scale(am.food.n, g) };
}
function totalsHTML() {
  const { g, n } = amountTotals();
  return `<div class="fd-tot-k"><b>${kcalTxt(n.kcal)}</b> kcal</div>
    <div class="fd-tot-m"><span class="m-p">${t('nut_p')} <b>${gTxt(n.p)}</b> g</span><span class="m-c">${t('nut_c')} <b>${gTxt(n.c)}</b> g</span><span class="m-f">${t('nut_f')} <b>${gTxt(n.f)}</b> g</span></div>
    ${am.por >= 0 ? `<div class="muted small center">= ${gTxt(g)} ${unitOf(am.food)}</div>` : ''}`;
}
function per100HTML(f) {
  const rows = [['kcal', 'kcal'], ['p', 'g'], ['c', 'g'], ['sug', 'g', true], ['f', 'g'], ['sat', 'g', true], ['fib', 'g'], ['salt', 'g']];
  return `<details class="fd-per"><summary>${t('foodPer100', { u: unitOf(f) })}</summary><table>${rows.map(([k, u, sub]) => `<tr class="${sub ? 'sub' : ''}"><td>${t('nut_' + k)}</td><td>${f.n[k] == null ? '–' : `${fmtNum(f.n[k])} ${u}`}</td></tr>`).join('')}</table></details>`;
}
function amountHTML() {
  const f = am.food;
  const por = f.portions || [];
  const porLabel = (p) => (hasWeight(p.name) ? p.name : `${p.name} (${gTxt(p.g)} ${unitOf(f)})`);
  const unitChips = [[-1, unitOf(f)], ...por.map((p, i) => [i, porLabel(p)])];
  // Eerste keer loggen en nog geen foto: vraag om een foto (niet verplicht)
  const cta = !hasAnyPhoto(f) && f.src !== 'nevo' && !f.used && !am.entry
    ? `<label class="fd-ph-cta">${icon('camera')}<span><b>${t('foodPhotoCta')}</b><small>${t('foodPhotoCtaSub')}</small></span>${photoField('am')}</label>` : '';
  return `<div class="fd-am-head"><label class="fd-am-ph" aria-label="${t(F.hasOwnPhoto(f.id) ? 'changePhoto' : 'addPhoto')}">${foodThumb(f, 'lg')}<span class="fd-ph-badge">${icon('camera')}</span>${photoField('am')}</label>
      <div><h3 class="sheet-title">${esc(F.foodName(f))}</h3><div class="muted small">${esc([f.brand, srcLabel(f), f.code].filter(Boolean).join(' · '))}</div></div>
      <button class="icon-btn fd-star ${f.fav ? 'on' : ''}" data-a="foodFav" aria-label="${t('foodFavs')}">${icon('star')}</button></div>
    ${cta}
    <div class="fd-am-row"><div class="ml-step wide">${stepper({ id: 'fd-amt', act: 'foodAmt', value: am.amt, step: am.por >= 0 ? POR_STEP : unitStep(f), cls: 'fd-am-in' })}</div>
      <div class="chips-scroll fd-units">${unitChips.map(([i, l]) => `<button class="fchip ${am.por === i ? 'on' : ''}" data-a="foodUnit" data-i="${i}">${esc(l)}</button>`).join('')}<button class="fchip ghost" data-a="foodAddPortion">+ ${t('foodPortion')}</button></div></div>
    <div class="fd-tot" id="fd-tot">${totalsHTML()}</div>
    ${am.ing ? '' : mealPick(am.meal, 'foodAmMeal')}
    ${per100HTML(f)}
    ${f.src === 'nevo' ? `<p class="fd-attr">${t('foodAttrNevo')}</p>` : ''}
    <div class="fd-am-btns">
      <button class="btn primary btn-block" data-a="foodAmSave">${am.entry ? t('save') : am.ing ? t('mlAddToMeal') : t('foodAdd')}</button>
      ${am.entry ? `<button class="btn ghost danger btn-block" data-a="foodAmDel">${t('delete')}</button>` : ''}
      ${f.src !== 'quick' ? `<button class="link small" data-a="foodEditProduct">${t(f.src === 'nevo' ? 'foodEditPortions' : 'foodEditProduct')}</button>` : ''}
    </div>`;
}

function openAmount(food, { key, meal, entry, ing }) {
  const por = food.portions || [];
  let p = -1;
  let amt = 100;
  if (entry) {
    p = entry.por ? por.findIndex((x) => x.name === entry.por.name) : -1;
    if (entry.por && p < 0) { food = { ...food, portions: [...por, entry.por] }; p = food.portions.length - 1; }
    amt = entry.amt;
  } else if (food.last) {
    p = food.last.por ? por.findIndex((x) => x.name === food.last.por) : -1;
    amt = food.last.amt;
    if (food.last.por && p < 0) amt = 100;
  } else if (por.length) { p = 0; amt = 1; }
  am = { food, key, meal, entry: entry || null, amt, por: p, ing: ing && draft && draft.id === ing ? ing : null };
  openSheet(amountHTML(), { cls: 'fd-am' });
  // Opgeslagen product van vóór 1.11.0: foto alsnog ophalen
  if (F.foodById(food.id) && F.needsImg(food) && navigator.onLine) {
    F.fillImg(food.id).then((got) => {
      const cur = F.foodById(food.id);
      if (!got || !cur || !am || am.food.id !== food.id) return;
      am.food.img = cur.img;
      refreshAmPhoto();
    }).catch(() => {});
  }
}

// Alleen de foto bovenin vernieuwen (de ingetypte hoeveelheid blijft staan)
function refreshAmPhoto() {
  const sh = sheetEl();
  const th = sh && sh.querySelector('.fd-am-ph .fd-th');
  if (!th) return;
  th.outerHTML = foodThumb(am.food, 'lg');
  const lab = sh.querySelector('.fd-am-ph');
  lab.setAttribute('aria-label', t(F.hasOwnPhoto(am.food.id) ? 'changePhoto' : 'addPhoto'));
  if (hasAnyPhoto(am.food)) { const c = sh.querySelector('.fd-ph-cta'); if (c) c.remove(); }
}

// Eigen foto van een product (vanuit het hoeveelheidsscherm of bij Product aanpassen)
CH.foodPhoto = async (el) => {
  const file = el.files && el.files[0];
  const ctx = el.dataset.ctx;
  el.value = '';
  if (!file) return;
  const f = ctx === 'pf' ? pf && pf.f : am && am.food;
  if (!f) return;
  try {
    const blob = await resizeImage(file, 800);
    if (!blob) throw new Error('resize');
    // Product bewaren (ook als het nog niet gelogd is), anders raakt de foto zoek
    if (!F.foodById(f.id)) F.upsertFood(f);
    const key = F.photoKey(f.id);
    forgetPhoto(key);
    await putPhoto(key, blob);
    toast(t('photoSaved'), 'check');
  } catch (e) {
    console.error(e);
    toast(t('photoFailed'));
    return;
  }
  if (ctx === 'am' && am && am.food.id === f.id) refreshAmPhoto();
  if (ctx === 'pf') refreshPfPhoto();
  refreshBehind();
};

// Lijst of dagboek achter het scherm bijwerken
function refreshBehind() {
  if (isAddRoute()) refreshList();
  else if (route.name === 'food' || route.name === 'mealedit') render();
}

IN.foodAmt = (el) => {
  am.amt = parseNum(el.value) || 0;
  const tot = document.getElementById('fd-tot');
  if (tot) tot.innerHTML = totalsHTML();
};
A.foodUnit = (el) => {
  const i = +el.dataset.i;
  if (i === am.por) return;
  // Omrekenen zodat de hoeveelheid ongeveer gelijk blijft
  const { g } = amountTotals();
  am.por = i;
  am.amt = i >= 0 ? Math.max(1, Math.round((g / am.food.portions[i].g) * 2) / 2 || 1) : Math.round(g) || 100;
  updateSheet(amountHTML());
};
A.foodAmMeal = (el) => { am.meal = el.dataset.m; updateSheet(amountHTML()); };
A.foodFav = () => {
  am.food.fav = !am.food.fav;
  if (F.foodById(am.food.id)) F.upsertFood(am.food);
  updateSheet(amountHTML());
};
A.foodAddPortion = async () => {
  const name = await promptText({ title: t('foodPortionName'), placeholder: t('foodPortionNamePh') });
  if (!name) return;
  const g = parseNum(await promptText({ title: t('foodPortionG', { u: unitOf(am.food) }), inputmode: 'decimal', placeholder: '30' }));
  if (!g || g <= 0) return;
  am.food = { ...am.food, portions: [...(am.food.portions || []), { name, g }] };
  am.por = am.food.portions.length - 1;
  am.amt = 1;
  if (F.foodById(am.food.id)) F.upsertFood(am.food);
  updateSheet(amountHTML());
};
A.foodAmSave = () => {
  if (!am.amt || am.amt <= 0) { const i = document.getElementById('fd-amt'); if (i) i.focus(); return; }
  const por = am.por >= 0 ? am.food.portions[am.por] : null;
  const e = F.makeEntry(am.food, { amt: am.amt, por, meal: am.meal });
  if (am.ing) {
    // Ingrediënt van een maaltijd (niet in het dagboek)
    if (am.entry) { e.id = am.entry.id; e.t = am.entry.t; }
    F.markUsed(am.food, am.amt, por);
    putIngredient(e, !!am.entry);
    return;
  }
  const day = F.getDay(am.key);
  if (am.entry) {
    const i = day.items.findIndex((x) => x.id === am.entry.id);
    e.id = am.entry.id;
    e.t = am.entry.t;
    if (i >= 0) day.items[i] = e; else day.items.push(e);
  } else day.items.push(e);
  F.saveDay(day);
  F.markUsed(am.food, am.amt, por);
  const editing = !!am.entry;
  closeSheet();
  if (editing || route.name !== 'foodadd') { render(); if (!editing) toast(t('foodAdded', { name: F.foodName(am.food) }), 'check'); }
  else added(t('foodAdded', { name: F.foodName(am.food) }));
};
A.foodAmDel = () => {
  if (am.ing) { dropIngredient(am.entry.id); return; }
  const key = am.key;
  const day = F.getDay(key);
  const old = day.items.find((x) => x.id === am.entry.id);
  day.items = day.items.filter((x) => x.id !== am.entry.id);
  F.saveDay(day);
  closeSheet();
  render();
  if (old) {
    toast(t('foodDeleted'), 'trash', { label: t('undo'), fn: () => { const d = F.getDay(key); d.items.push(old); d.items.sort((a, b) => a.t - b.t); F.saveDay(d); render(); } });
  }
};
A.foodEditEntry = (el) => {
  const key = el.dataset.k;
  const e = F.getDay(key).items.find((x) => x.id === el.dataset.id);
  if (!e) return;
  if (e.src === 'meal') { openMealAmount(e, { key, meal: e.meal, entry: e }); return; }
  if (e.src === 'quick' || !e.food) { openQuick(key, e.meal, e); return; }
  openAmount(entryToFood(e), { key, meal: e.meal, entry: e });
};
// Product van een regel; bestaat het niet meer, dan uit de momentopname
function entryToFood(e) {
  const g100 = e.g ? 100 / e.g : 0;
  return F.foodById(e.food) || {
    id: e.food, src: e.src, name: e.name, nameEn: e.nameEn, brand: e.brand, unit: e.unit,
    n: Object.fromEntries(F.NUTR.map((k) => [k, e.n[k] == null ? null : Math.round(e.n[k] * g100 * 10) / 10])),
    portions: e.por ? [e.por] : [],
  };
}
A.foodEditProduct = () => {
  const f = am.food;
  const ctx = { key: am.key, meal: am.meal, entry: am.entry, ing: am.ing };
  closeSheet();
  setTimeout(() => openProductForm(f, { then: 'amount', ...ctx }), 220);
};

// ---------- Snel toevoegen (kcal en macro's voor 1 portie, keer het aantal porties) ----------
// ing = id van de maaltijd waar dit een ingrediënt van wordt (anders gaat het in het dagboek)
let qa = null;
function openQuick(key, meal, entry, ing) {
  qa = { key, meal, entry: entry || null, ing: ing && draft && draft.id === ing ? ing : null };
  const n = entry ? F.quickPer(entry) : {};
  const v = (x) => (x == null ? '' : fmtNum(x));
  openSheet(`<h3 class="sheet-title">${t('foodQuick')}</h3>
    <label class="field"><span>${t('foodQuickName')}</span><input id="qa-name" value="${esc(entry ? entry.name : '')}" placeholder="${t('foodQuickNamePh')}" autocomplete="off"></label>
    <div class="field-row qa-por"><label class="field"><span>${t('foodQuickPor')}</span><input id="qa-por" value="${esc(entry && entry.por ? entry.por.name : '')}" placeholder="${t('foodQuickPorPh')}" autocomplete="off"></label>
      <div class="field"><span>${t('foodQuickCount')}</span><div class="ml-step">${stepper({ id: 'qa-count', act: 'qaCount', value: entry ? F.quickCount(entry) : 1, step: POR_STEP, label: t('foodQuickCount') })}</div></div></div>
    <p class="field-l qa-per">${t('foodQuickPer')}</p>
    <div class="field-row"><label class="field"><span>kcal</span><input id="qa-kcal" data-in="qaCount" inputmode="decimal" value="${v(n.kcal)}"></label>
      <label class="field"><span>${t('nut_p')} (g)</span><input id="qa-p" data-in="qaCount" inputmode="decimal" value="${v(n.p)}"></label></div>
    <div class="field-row"><label class="field"><span>${t('nut_c')} (g)</span><input id="qa-c" data-in="qaCount" inputmode="decimal" value="${v(n.c)}"></label>
      <label class="field"><span>${t('nut_f')} (g)</span><input id="qa-f" data-in="qaCount" inputmode="decimal" value="${v(n.f)}"></label></div>
    <p class="qa-tot" id="qa-tot">${qaTotalText()}</p>
    ${qa.ing ? '' : mealPick(qa.meal, 'foodQaMeal')}
    <button class="btn primary btn-block" data-a="foodQaSave">${entry ? t('save') : qa.ing ? t('mlAddToMeal') : t('foodAdd')}</button>
    ${entry ? `<button class="btn ghost danger btn-block" data-a="foodQaDel">${t('delete')}</button>` : ''}`, { cls: 'fd-am' });
  setTimeout(() => { const i = document.getElementById('qa-kcal'); if (i && !entry) i.focus(); }, 250);
}
// "Totaal voor 2 porties: 1.120 kcal · …" (alleen als het aantal niet 1 is)
function qaTotalText() {
  const val = (id) => { const e = document.getElementById(id); return e ? parseNum(e.value) : null; };
  const count = document.getElementById('qa-count') ? val('qa-count') : qa.entry ? F.quickCount(qa.entry) : 1;
  if (!count || count === 1) return '';
  const per = document.getElementById('qa-kcal') ? { kcal: val('qa-kcal'), p: val('qa-p'), c: val('qa-c'), f: val('qa-f') } : F.quickPer(qa.entry);
  if (per.kcal == null) return '';
  const m = [['p', per.p], ['c', per.c], ['f', per.f]].filter(([, x]) => x != null).map(([k, x]) => `${t('nut_' + k)} ${gTxt(x * count)} g`);
  return esc(t('foodQuickTotal', { n: fmtNum(count), kcal: kcalTxt(per.kcal * count) }) + (m.length ? ' · ' + m.join(' · ') : ''));
}
IN.qaCount = () => { const el = document.getElementById('qa-tot'); if (el) el.innerHTML = qaTotalText(); };
A.foodQuickAdd = () => openQuick(add.key || F.todayKey(), add.m || F.mealNow(), null, add.ing);
A.foodQaMeal = (el) => {
  qa.meal = el.dataset.m;
  sheetEl().querySelectorAll('[data-a="foodQaMeal"]').forEach((b) => b.classList.toggle('on', b.dataset.m === qa.meal));
};
A.foodQaSave = () => {
  const val = (id) => parseNum(document.getElementById(id).value);
  const kcal = val('qa-kcal');
  if (kcal == null || kcal < 0) { document.getElementById('qa-kcal').focus(); return; }
  const count = val('qa-count');
  if (count != null && count <= 0) { document.getElementById('qa-count').focus(); return; }
  const e = F.quickEntry({ name: document.getElementById('qa-name').value.trim(), kcal, p: val('qa-p'), c: val('qa-c'), f: val('qa-f'), meal: qa.meal, por: document.getElementById('qa-por').value.trim().slice(0, 40), count: count || 1 });
  if (qa.ing) {
    if (qa.entry) { e.id = qa.entry.id; e.t = qa.entry.t; }
    putIngredient(e, !!qa.entry);
    return;
  }
  const day = F.getDay(qa.key);
  if (qa.entry) {
    e.id = qa.entry.id;
    e.t = qa.entry.t;
    day.items = day.items.map((x) => (x.id === e.id ? e : x));
  } else day.items.push(e);
  F.saveDay(day);
  const editing = !!qa.entry;
  closeSheet();
  if (route.name === 'foodadd' && !editing) added(t('foodAdded', { name: e.name || t('foodQuick') }));
  else render();
};
A.foodQaDel = () => {
  if (qa.ing) { dropIngredient(qa.entry.id); return; }
  const day = F.getDay(qa.key);
  day.items = day.items.filter((x) => x.id !== qa.entry.id);
  F.saveDay(day);
  closeSheet();
  render();
};

// ---------- Eigen product (of product aanvullen/corrigeren) ----------
let pf = null;
const PF_NUT = [['kcal', 'kcal'], ['p', 'g'], ['c', 'g'], ['sug', 'g'], ['f', 'g'], ['sat', 'g'], ['fib', 'g'], ['salt', 'g']];

function openProductForm(food, ctx) {
  const f = food ? clone(food) : { id: uid(), src: 'own', name: add.q.trim() || '', brand: '', code: ctx.code || '', unit: 'g', n: {}, portions: [] };
  if (ctx.code && !f.code) f.code = ctx.code;
  if (!f.portions) f.portions = [];
  pf = { f, ctx, isNew: !food || !F.foodById(food.id) };
  const nevo = f.src === 'nevo';
  const v = (x) => (x == null ? '' : fmtNum(x));
  const por = f.portions[0] || { name: '', g: null };
  openSheet(`<h3 class="sheet-title">${nevo ? t('foodEditPortions') : pf.isNew && f.src === 'own' ? t('foodNewOwn') : t('foodEditProduct')}</h3>
    ${nevo ? `<p class="muted small">${t('foodNevoLocked')}</p>` : `
    <label class="field"><span>${t('foodName')}</span><input id="pf-name" value="${esc(f.name)}" placeholder="${t('foodNamePh')}" autocomplete="off"></label>
    <div class="field-row"><label class="field"><span>${t('foodBrand')}</span><input id="pf-brand" value="${esc(f.brand || '')}" autocomplete="off"></label>
      <label class="field"><span>${t('foodBarcode')}</span><input id="pf-code" inputmode="numeric" value="${esc(f.code || '')}" autocomplete="off"></label></div>
    <div class="seg small"><button class="${f.unit !== 'ml' ? 'on' : ''}" data-a="pfUnit" data-u="g">${t('foodPer100g')}</button><button class="${f.unit === 'ml' ? 'on' : ''}" data-a="pfUnit" data-u="ml">${t('foodPer100ml')}</button></div>
    <div class="pf-grid">${PF_NUT.map(([k, u]) => `<label class="field"><span>${t('nut_' + k)}${u === 'g' ? ' (g)' : ''}</span><input id="pf-${k}" inputmode="decimal" value="${v(f.n[k])}"></label>`).join('')}</div>
    <p class="muted small">${t('foodLabelHint')}</p>`}
    <div class="field-row"><label class="field"><span>${t('foodPortion')}</span><input id="pf-por" value="${esc(por.name)}" placeholder="${t('foodPortionNamePh')}" autocomplete="off"></label>
      <label class="field"><span>${t('foodPortionG', { u: f.unit === 'ml' ? 'ml' : 'g' })}</span><input id="pf-porg" inputmode="decimal" value="${v(por.g)}"></label></div>
    ${pf.isNew ? '' : pfPhotoHTML()}
    <button class="btn primary btn-block" data-a="pfSave">${t('save')}</button>
    ${!pf.isNew && f.src === 'own' ? `<button class="btn ghost danger btn-block" data-a="pfDel">${t('foodDeleteProduct')}</button>` : ''}`, { cls: 'fd-am' });
}
// Foto bij een bestaand product: toevoegen, vervangen of weghalen
function pfPhotoHTML() {
  const f = pf.f;
  const own = F.hasOwnPhoto(f.id);
  return `<div class="pf-photo">${foodThumb(f, 'lg')}<div class="pf-photo-btns">
      <label class="btn secondary">${icon('camera', 'sm')} ${t(own ? 'changePhoto' : 'addPhoto')}${photoField('pf')}</label>
      ${own ? `<button class="btn danger-ghost" data-a="foodPhotoDel">${icon('trash', 'sm')} ${t('deletePhoto')}</button>` : ''}
    </div></div>
    <p class="muted small">${t('foodPhotoHint')}</p>`;
}
function refreshPfPhoto() {
  const sh = sheetEl();
  const row = sh && sh.querySelector('.pf-photo');
  if (!row || !pf) return;
  row.nextElementSibling.remove();
  row.outerHTML = pfPhotoHTML();
}
A.foodPhotoDel = async () => {
  if (!pf) return;
  const f = pf.f;
  const ok = await confirmDialog({ title: t('deletePhotoQ'), text: F.foodName(f), ok: t('delete'), danger: true });
  if (!ok) return;
  const key = F.photoKey(f.id);
  forgetPhoto(key);
  await deletePhoto(key);
  refreshPfPhoto();
  refreshBehind();
};

A.pfUnit = (el) => {
  pf.f.unit = el.dataset.u;
  sheetEl().querySelectorAll('[data-a="pfUnit"]').forEach((b) => b.classList.toggle('on', b.dataset.u === pf.f.unit));
};
A.pfSave = () => {
  const f = pf.f;
  const get = (id) => { const e = document.getElementById(id); return e ? e.value.trim() : ''; };
  if (f.src !== 'nevo') {
    const name = get('pf-name');
    if (!name) { document.getElementById('pf-name').focus(); return; }
    const n = {};
    PF_NUT.forEach(([k]) => { n[k] = parseNum(get('pf-' + k)); });
    if (n.kcal == null) { document.getElementById('pf-kcal').focus(); toast(t('foodNeedKcal'), 'warn'); return; }
    f.name = name;
    if (f.nameEn && f.src !== 'own') delete f.nameEn;
    f.brand = get('pf-brand');
    f.code = get('pf-code').replace(/\D/g, '');
    f.n = n;
    if (f.src === 'off') f.edited = true;
  }
  const pn = get('pf-por');
  const pg = parseNum(get('pf-porg'));
  const rest = f.portions.slice(1);
  f.portions = pn && pg > 0 ? [{ name: pn, g: pg }, ...rest] : rest;
  F.upsertFood(f);
  const ctx = pf.ctx;
  closeSheet();
  if (ctx.then === 'amount') setTimeout(() => openAmount(f, { key: ctx.key || add.key || F.todayKey(), meal: ctx.meal || add.m || F.mealNow(), entry: ctx.entry, ing: ctx.ing }), 220);
  else { toast(t('saved'), 'check'); if (isAddRoute()) refreshList(); }
};
A.pfDel = async () => {
  const ok = await confirmDialog({ title: t('foodDeleteProductQ'), text: pf.f.name, ok: t('delete'), danger: true });
  if (!ok) return;
  forgetPhoto(F.photoKey(pf.f.id));
  F.deleteFood(pf.f.id);
  closeSheet();
  if (isAddRoute()) refreshList(); else render();
};
A.foodOwnNew = () => openProductForm(null, { then: 'amount', ...addCtx() });

// ---------- Doelen ----------
function goalsHTML(g) {
  const macroK = g.p * 4 + g.c * 4 + g.f * 9;
  return `<h3 class="sheet-title">${t('foodGoals')}</h3>
    <div class="field-row"><label class="field"><span>${t('foodGoalKcal')}</span><input id="gl-kcal" inputmode="numeric" value="${g.kcal}"></label>
      <label class="field"><span>${t('foodGoalTrain')}</span><input id="gl-train" inputmode="numeric" value="${g.train || ''}" placeholder="0"></label></div>
    <div class="field-row three"><label class="field"><span>${t('nut_p')} (g)</span><input id="gl-p" inputmode="numeric" value="${g.p}" data-in="glMacro"></label>
      <label class="field"><span>${t('nut_c')} (g)</span><input id="gl-c" inputmode="numeric" value="${g.c}" data-in="glMacro"></label>
      <label class="field"><span>${t('nut_f')} (g)</span><input id="gl-f" inputmode="numeric" value="${g.f}" data-in="glMacro"></label></div>
    <p class="muted small" id="gl-sum">${t('foodMacroSum', { kcal: fmtBig(macroK) })}</p>
    <p class="muted small">${t('foodGoalTrainHint')}</p>
    <button class="btn secondary btn-block" data-a="foodCalc">${icon('sliders', 'sm')} ${t('foodCalc')}</button>
    <button class="btn primary btn-block" data-a="glSave">${t('save')}</button>`;
}
function openGoals(over) { openSheet(goalsHTML({ ...F.goals(), ...(over || {}) }), { cls: 'fd-am' }); }
A.foodGoals = () => openGoals();
IN.glMacro = () => {
  const v = (id) => parseNum(document.getElementById(id).value) || 0;
  document.getElementById('gl-sum').textContent = t('foodMacroSum', { kcal: fmtBig(v('gl-p') * 4 + v('gl-c') * 4 + v('gl-f') * 9) });
};
A.glSave = () => {
  const v = (id) => Math.max(0, Math.round(parseNum(document.getElementById(id).value) || 0));
  const g = { kcal: v('gl-kcal') || F.DEFAULT_GOALS.kcal, p: v('gl-p'), c: v('gl-c'), f: v('gl-f'), train: v('gl-train') };
  F.setGoals(g);
  closeSheet();
  render();
  toast(t('saved'), 'check');
};

// Rekenhulp (Mifflin-St Jeor)
const ACTS = [[1.2, 'foodAct1'], [1.375, 'foodAct2'], [1.55, 'foodAct3'], [1.725, 'foodAct4']];
const AIMS = [[-500, 'foodAimCut'], [0, 'foodAimKeep'], [300, 'foodAimBulk']];
let calc = null;
function calcHTML() {
  const c = calc;
  const r = c.res;
  return `<h3 class="sheet-title">${t('foodCalc')}</h3>
    <div class="seg small">${[['m', t('foodMale')], ['f', t('foodFemale')]].map(([k, l]) => `<button class="${c.sex === k ? 'on' : ''}" data-a="calcSet" data-k="sex" data-v="${k}">${l}</button>`).join('')}</div>
    <div class="field-row three"><label class="field"><span>${t('foodAge')}</span><input id="cl-age" inputmode="numeric" value="${c.age || ''}"></label>
      <label class="field"><span>${t('foodHeight')}</span><input id="cl-cm" inputmode="numeric" value="${c.cm || ''}"></label>
      <label class="field"><span>${t('foodWeight')}</span><input id="cl-kg" inputmode="decimal" value="${c.kg ? fmtNum(c.kg) : ''}"></label></div>
    <p class="field-l">${t('foodActivity')}</p>
    <div class="fd-opts">${ACTS.map(([v, k]) => `<button class="fd-opt ${c.act === v ? 'on' : ''}" data-a="calcSet" data-k="act" data-v="${v}">${t(k)}</button>`).join('')}</div>
    <p class="field-l">${t('foodAim')}</p>
    <div class="seg small">${AIMS.map(([v, k]) => `<button class="${c.aim === v ? 'on' : ''}" data-a="calcSet" data-k="aim" data-v="${v}">${t(k)}</button>`).join('')}</div>
    ${r ? `<div class="fd-calc-res"><div><b>${fmtBig(r.kcal)}</b> kcal</div><div class="muted small">${t('nut_p')} ${r.p} g · ${t('nut_c')} ${r.c} g · ${t('nut_f')} ${r.f} g</div><div class="muted small">${t('foodCalcExplain', { bmr: fmtBig(r.bmr), tdee: fmtBig(r.tdee) })}</div></div>` : ''}
    <button class="btn ${r ? 'secondary' : 'primary'} btn-block" data-a="calcRun">${t('foodCalcRun')}</button>
    ${r ? `<button class="btn primary btn-block" data-a="calcUse">${t('foodCalcUse')}</button>` : ''}
    <p class="muted small">${t('foodCalcNote')}</p>`;
}
function readCalc() {
  const v = (id) => { const e = document.getElementById(id); return e ? parseNum(e.value) : null; };
  calc.age = v('cl-age');
  calc.cm = v('cl-cm');
  calc.kg = v('cl-kg');
}
A.foodCalc = () => {
  const lastBw = [...S.bodyweight].sort((a, b) => b.t - a.t)[0];
  const p = F.calcProfile() || {};
  calc = { sex: p.sex || 'm', age: p.age || null, cm: p.cm || null, kg: lastBw ? lastBw.kg : p.kg || null, act: p.act || 1.55, aim: p.aim != null ? p.aim : 0, res: null };
  closeSheet();
  setTimeout(() => openSheet(calcHTML(), { cls: 'fd-am' }), 220);
};
A.calcSet = (el) => {
  readCalc();
  const k = el.dataset.k;
  calc[k] = k === 'sex' ? el.dataset.v : +el.dataset.v;
  calc.res = null;
  updateSheet(calcHTML());
};
A.calcRun = () => {
  readCalc();
  if (!calc.age || !calc.cm || !calc.kg) { toast(t('foodCalcMissing'), 'warn'); return; }
  calc.res = F.calcGoals(calc);
  F.setCalcProfile({ sex: calc.sex, age: calc.age, cm: calc.cm, kg: calc.kg, act: calc.act, aim: calc.aim });
  updateSheet(calcHTML());
};
A.calcUse = () => {
  const r = calc.res;
  closeSheet();
  setTimeout(() => openGoals({ kcal: r.kcal, p: r.p, c: r.c, f: r.f }), 220);
};
