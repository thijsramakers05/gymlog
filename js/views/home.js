// Startscherm: gym kiezen, workouts van die gym, starten.
import { S, persist } from '../store.js';
import { A, CH, registerView, render, go } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, relDay, uid, clone } from '../util.js';
import { curGym, exName, resolveEx, tplLastDone, gymName } from '../logic.js';
import { pickGym } from './shared.js';
import { startWorkout } from './workout.js';
import { actionSheet, choose, confirmDialog, openSheet, closeSheet, toast } from '../ui.js';
import { markManual, offerSaveLoc } from '../gymloc.js';
import { planStrip } from './plan.js';
import './cardio.js';
import { enduMode } from '../endu.js';
import { modeTitle, enduView, enduMini } from './endu.js';

function tplCard(tpl, gid) {
  const names = tpl.items.map((it) => exName(resolveEx(tpl, it, gid)));
  const sets = tpl.items.reduce((n, it) => n + it.sets.length, 0);
  const last = tplLastDone(tpl.id);
  return `<div class="card tpl" data-a="openTpl" data-id="${tpl.id}">
    <div class="tpl-top"><div class="tpl-titles"><div class="tpl-name">${esc(tpl.name)}</div>
      <div class="tpl-sub">${tpl.gymId ? '' : t('allGyms') + ' · '}${t('nExercises', { n: tpl.items.length })} · ${t('nSets', { n: sets })}</div></div>
      <button class="icon-btn" data-a="tplMenu" data-id="${tpl.id}" aria-label="${t('more')}">${icon('more')}</button></div>
    ${names.length ? `<div class="tpl-ex">${esc(names.join(' · '))}</div>` : ''}
    ${tpl.note ? `<div class="tpl-note">${icon('note', 'xs')} ${esc(tpl.note)}</div>` : ''}
    <div class="tpl-bottom"><span class="muted small">${last ? t('lastDone', { when: relDay(last) }) : t('neverDone')}</span>
      <button class="btn small primary" data-a="startTpl" data-id="${tpl.id}">${icon('play', 'sm')} ${t('start')}</button></div>
  </div>`;
}

// Workouts die bij een andere gym horen (workouts voor "Alle gyms" staan al overal)
const otherTpls = (gid) => S.templates.filter((x) => x.gymId && x.gymId !== gid);

function emptyCard(other) {
  if (!other) {
    return `<div class="empty card">${icon('dumbbell', 'lg')}<h3>${t('noWorkoutsTitle')}</h3><p class="muted">${t('noWorkoutsText')}</p>
      <div class="empty-btns"><button class="btn primary" data-a="go" data-to="import">${icon('upload', 'sm')} ${t('importSchedule')}</button><button class="btn secondary" data-a="newTpl">${t('newWorkout')}</button></div></div>`;
  }
  return `<div class="empty card">${icon('dumbbell', 'lg')}<h3>${t('noWorkoutsTitle')}</h3><p class="muted">${t('noWorkoutsSame')}</p>
    <div class="empty-btns"><button class="btn primary" data-a="takeOver">${icon('copy', 'sm')} ${t('takeOver')}</button><button class="btn secondary" data-a="newTpl">${t('newWorkout')}</button></div>
    <button class="link small empty-link" data-a="go" data-to="import">${icon('upload', 'sm')} ${t('importSchedule')}</button></div>`;
}

registerView('home', () => {
  if (enduMode()) return enduView(); // Duursport: schema's voor hardlopen, fietsen en zwemmen (views/endu.js)
  const gym = curGym();
  const gid = gym ? gym.id : null;
  const tpls = S.templates.filter((x) => !x.gymId || x.gymId === gid);
  const other = otherTpls(gid).length;
  return `<header class="big-head">${modeTitle()}<button class="head-pill" data-a="go" data-to="exercises">${icon('list', 'sm')}<span>${t('tabExercises')}</span></button></header>
    ${planStrip()}
    ${enduMini()}
    <button class="gym-chip" data-a="homeGym">${icon('pin')}<span>${esc(gym ? gym.name : t('chooseGym'))}</span>${icon('chevD', 'sm')}</button>
    <div class="start-row"><button class="btn secondary start-empty" data-a="startEmpty">${icon('plus')}<span>${t('startEmptyShort')}</span></button><button class="btn secondary start-cardio" data-a="logCardio">${icon('run')}<span>${t('cdLogShort')}</span></button></div>
    <div class="section-head"><h2>${t('workouts')}</h2>
      <div class="sh-actions"><button class="link" data-a="go" data-to="import">${icon('upload', 'sm')} ${t('import')}</button><button class="link" data-a="newTpl">${icon('plus', 'sm')} ${t('new')}</button></div></div>
    ${tpls.length ? tpls.map((x) => tplCard(x, gid)).join('') : emptyCard(other && gid)}
    ${other && tpls.length ? `<p class="muted center small">${t('otherGymWorkouts2', { n: other })} ${gid ? `<button class="link small" data-a="takeOver">${t('takeOverHere')}</button>` : ''}</p>` : ''}`;
}, { tab: 'home' });

A.homeGym = async () => {
  const before = S.gyms.length;
  const prev = S.settings.gymId;
  const g = await pickGym({ current: prev });
  if (!g || g === 'all') return;
  if (g !== prev) markManual();
  S.settings.gymId = g;
  persist('settings');
  render();
  // Nieuwe gym: meteen vragen wat je daar gaat doen
  if (S.gyms.length > before && otherTpls(g).length) newGymChoice(g, prev);
};

async function newGymChoice(gid, from) {
  const fromHas = from && S.templates.some((x) => x.gymId === from);
  const v = await choose({
    title: t('newGymQ', { gym: gymName(gid) }),
    text: t('newGymText'),
    options: [
      { label: fromHas ? t('takeOverFrom', { gym: gymName(from) }) : t('takeOverOther'), value: 'take', primary: true },
      { label: t('newWorkout'), value: 'new' },
      { label: t('importSchedule'), value: 'import' },
      { label: t('later'), value: null },
    ],
  });
  if (v === 'take') takeOverSheet(gid, from);
  else if (v === 'new') A.newTpl();
  else if (v === 'import') go('import');
}

// ---------- Workouts van een andere gym overnemen ----------
// Samen (standaard): de workout gaat naar "Alle gyms", één schema voor overal.
// Kopie: een eigen workout voor deze gym. In beide gevallen neemt de nieuwe gym het gekozen materiaal over.
let take = null;

function takeHint() {
  return take.copy ? t('takeCopyHint', { gym: gymName(take.gid) }) : t('takeShareHint');
}

// De gym waarvan je het laatst een workout deed (of anders de eerste met workouts)
function recentGym(list) {
  let best = null;
  let when = -1;
  list.forEach((x) => { const d = tplLastDone(x.id) || 0; if (d > when) { when = d; best = x.gymId; } });
  return best;
}

function takeOverSheet(gid, from) {
  const list = otherTpls(gid);
  if (!list.length) return;
  if (!from || !list.some((x) => x.gymId === from)) from = recentGym(list);
  // Bovenaan (en aangevinkt) de workouts van de gym waar je net was; anders alles
  const fromList = list.filter((x) => x.gymId === from);
  const pre = fromList.length ? fromList : list;
  const order = [...new Set([from, ...S.gyms.map((g) => g.id)])];
  list.sort((a, b) => order.indexOf(a.gymId) - order.indexOf(b.gymId));
  take = { gid, sel: new Set(pre.map((x) => x.id)), copy: false };
  const html = `<div class="as-title">${esc(t('takeTitle', { gym: gymName(gid) }))}<small>${t('takeSub')}</small></div>
    <div class="pick-list">${list.map((x) => `<button class="pick-row ${take.sel.has(x.id) ? 'on' : ''}" data-a="takeToggle" data-id="${x.id}"><span class="lr-main">${esc(x.name)}<small>${esc(gymName(x.gymId))} · ${t('nExercises', { n: x.items.length })}</small></span><span class="pick-check">${icon('check', 'sm')}</span></button>`).join('')}</div>
    <label class="toggle-row take-copy"><span>${t('takeCopy')}<small data-take-hint>${esc(takeHint())}</small></span><input type="checkbox" data-ch="takeCopy"></label>
    <div class="pick-btns"><button class="btn secondary" data-a="closeSheet">${t('cancel')}</button><button class="btn primary" data-a="takeDone">${t('add')}</button></div>`;
  openSheet(html, { cls: 'as take-over', onClose: () => { take = null; } });
}

A.takeOver = () => takeOverSheet(S.settings.gymId, null);
A.takeToggle = (el) => {
  if (!take) return;
  const id = el.dataset.id;
  if (take.sel.has(id)) take.sel.delete(id); else take.sel.add(id);
  el.classList.toggle('on', take.sel.has(id));
};
CH.takeCopy = (el) => {
  if (!take) return;
  take.copy = el.checked;
  const h = document.querySelector('[data-take-hint]');
  if (h) h.textContent = takeHint();
};

const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
// Het materiaal dat het schema voor de oude gym onthield, ook voor de nieuwe gym gebruiken
function carryEquip(it, from, to) {
  if (has(it.equips, from) && !has(it.equips, to)) it.equips = { ...it.equips, [to]: it.equips[from] };
}

A.takeDone = () => {
  if (!take) return;
  const picked = S.templates.filter((x) => take.sel.has(x.id) && x.gymId && x.gymId !== take.gid);
  if (!picked.length) { toast(t('takeNone')); return; }
  const { gid, copy } = take;
  picked.forEach((tpl) => {
    const from = tpl.gymId;
    if (copy) {
      const c = clone(tpl);
      c.id = uid();
      c.gymId = gid;
      c.items.forEach((it) => { it.id = uid(); carryEquip(it, from, gid); });
      S.templates.splice(S.templates.indexOf(tpl) + 1, 0, c);
    } else {
      tpl.gymId = null;
      tpl.items.forEach((it) => carryEquip(it, from, gid));
    }
  });
  persist('templates');
  closeSheet();
  render();
  toast(t(copy ? 'takeCopied' : 'takeShared', { n: picked.length }), 'check');
};

export async function beginWorkout(tpl) {
  if (S.active) {
    const c = await choose({
      title: t('activeExistsTitle'),
      text: t('activeExistsText', { name: S.active.name }),
      options: [
        { label: t('resume'), value: 'resume', primary: true },
        { label: t('discardAndStart'), value: 'new', danger: true },
        { label: t('cancel'), value: null },
      ],
    });
    if (c === 'resume') { go('workout'); return; }
    if (c !== 'new') return;
  }
  if (tpl && tpl.gymId && tpl.gymId !== S.settings.gymId) {
    S.settings.gymId = tpl.gymId;
    persist('settings');
  }
  startWorkout(tpl);
  // Eén keer per gym: "Gym onthouden?" (dan kiest Gymbie hem voortaan zelf als je er bent)
  setTimeout(() => { offerSaveLoc().catch(() => {}); }, 700);
}

A.startEmpty = () => beginWorkout(null);
A.startTpl = (el) => beginWorkout(S.templates.find((x) => x.id === el.dataset.id));
A.openTpl = (el) => go('tpl/' + el.dataset.id);
A.newTpl = () => {
  const tpl = { id: uid(), name: t('newWorkout'), gymId: S.settings.gymId || null, note: '', items: [] };
  S.templates.push(tpl);
  persist('templates');
  go('tpl/' + tpl.id);
};

A.tplMenu = async (el) => {
  const tpl = S.templates.find((x) => x.id === el.dataset.id);
  if (!tpl) return;
  const v = await actionSheet({
    title: tpl.name,
    options: [
      { label: t('start'), value: 'start', icon: 'play' },
      { label: t('edit'), value: 'edit', icon: 'note' },
      { label: t('duplicate'), value: 'dup', icon: 'copy' },
      { label: t('delete'), value: 'del', icon: 'trash', danger: true },
    ],
  });
  if (v === 'start') beginWorkout(tpl);
  else if (v === 'edit') go('tpl/' + tpl.id);
  else if (v === 'dup') {
    const c = clone(tpl);
    c.id = uid();
    c.name = tpl.name + ' (2)';
    c.items.forEach((it) => { it.id = uid(); });
    S.templates.splice(S.templates.indexOf(tpl) + 1, 0, c);
    persist('templates');
    render();
  } else if (v === 'del') {
    const ok = await confirmDialog({ title: t('deleteWorkoutQ'), text: tpl.name, ok: t('delete'), danger: true });
    if (ok) { S.templates = S.templates.filter((x) => x.id !== tpl.id); persist('templates'); render(); }
  }
};
