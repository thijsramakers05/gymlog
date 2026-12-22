// Scherm "Verwijderde workouts" (1.30.0) en de vragen bij het verwijderen.
import { S } from '../store.js';
import { A, registerView, render } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, fmtDate, relDay } from '../util.js';
import { exName, gymName } from '../logic.js';
import { navBar, gOnly } from './shared.js';
import { confirmDialog, toast } from '../ui.js';
import { isCardio } from '../plan.js';
import { cardioTitle, cardioStatsLine } from './cardio.js';
import {
  trashTpl, trashSession, trashItems, lostTpls, trashCount, daysLeft, restoreTrash, rebuildTpl, dropTrash, dropLost, emptyTrash,
} from '../trash.js';

const backToast = (d) => {
  const g = gymName(d.gymId);
  toast(g ? t('trBackGym', { name: d.name, gym: g }) : t('trBack', { name: d.name }), 'check');
};
const undoToast = (e) => {
  toast(t('trMoved', { name: e.data.name }), 'trash', {
    label: t('undo'),
    fn: async () => { const d = await restoreTrash(e.id); render(); if (d) backToast(d); },
  });
};

// ---------- Verwijderen (vanuit Training, de workout zelf en Historie) ----------
export async function askDeleteTpl(tpl) {
  const keep = tpl.items.length || tpl.note;
  const ok = await confirmDialog({ title: t('deleteWorkoutQ'), text: keep ? `${tpl.name}\n\n${t('trKeep')}` : tpl.name, ok: t('delete'), danger: true });
  if (!ok || !S.templates.includes(tpl)) return false;
  const e = trashTpl(tpl);
  if (e) undoToast(e);
  return true;
}
export async function askDeleteSession(s) {
  const text = isCardio(s) ? (s.garminId ? 'deleteGarminText' : 'deleteCardioText') : gOnly(s) ? 'deleteGarminText' : 'deleteSessionText';
  const ok = await confirmDialog({ title: t('deleteSessionQ'), text: `${t(text)}\n\n${t('trKeep')}`, ok: t('delete'), danger: true });
  if (!ok) return false;
  undoToast(await trashSession(s));
  return true;
}

// ---------- Het mapje ----------
export const trashLink = () => {
  const n = trashCount();
  return n ? `<div class="tr-link"><button class="link small" data-a="go" data-to="trash">${icon('trash', 'sm')} ${t('trLink', { n })}</button></div>` : '';
};
export const trashRow = () => {
  const n = trashCount();
  return n ? `<button class="list-row" data-a="go" data-to="trash">${icon('trash')}<span class="lr-main">${t('trTitle')}<small>${t('trRowSub')}</small></span><span class="muted">${n}</span>${icon('chevR', 'sm muted')}</button>` : '';
};

const exLine = (items) => (items.length ? `<div class="tpl-ex">${esc(items.map((it) => exName(it.exerciseId)).filter((x) => x !== '—').join(' · '))}</div>` : '');
const gymOf = (e) => (e.data.gymId ? gymName(e.data.gymId) || (e.gym && e.gym.name) || t('noGym') : e.k === 'tpl' ? t('allGyms') : '');

function card({ title, sub, body, left, act, id, label }) {
  return `<div class="card tr-card">
    <div class="tpl-name">${title}</div><div class="tpl-sub">${sub}</div>${body}
    <div class="tpl-bottom"><span class="muted small">${left}</span>
      <span class="tr-acts"><button class="icon-btn" data-a="${act}Del" data-id="${esc(id)}" aria-label="${t('trDelete')}">${icon('trash', 'sm')}</button><button class="btn small primary" data-a="${act}" data-id="${esc(id)}">${label}</button></span></div>
  </div>`;
}

function trashCard(e) {
  const d = e.data;
  const n = daysLeft(e);
  const cd = e.k === 'ses' && isCardio(d);
  const bits = [e.k === 'ses' ? fmtDate(d.start, true) : '', gymOf(e), d.items.length ? t('nExercises', { n: d.items.length }) : ''].filter(Boolean);
  return card({
    title: cd ? cardioTitle(d) : esc(d.name),
    sub: esc(bits.join(' · ')),
    body: cd ? cardioStatsLine(d) : exLine(d.items),
    left: n === 1 ? t('trDay1') : t('trDays', { n }),
    act: 'trBack',
    id: e.id,
    label: t('trRestore'),
  });
}
const lostCard = ({ ref, s }) => card({
  title: esc(s.name),
  sub: esc([gymName(s.gymId) || t('noGym'), t('nExercises', { n: s.items.length })].join(' · ')),
  body: exLine(s.items),
  left: esc(t('lastDone', { when: relDay(s.start) })),
  act: 'trBuild',
  id: ref,
  label: t('trRebuild'),
});

registerView('trash', () => {
  const items = trashItems();
  const tpls = items.filter((e) => e.k === 'tpl');
  const ses = items.filter((e) => e.k === 'ses');
  const lost = lostTpls();
  if (!items.length && !lost.length) {
    return `${navBar({ title: t('trTitle') })}<div class="empty card">${icon('trash', 'lg')}<h3>${t('trNone')}</h3><p class="muted">${t('trNoneText')}</p></div>`;
  }
  return `${navBar({ title: t('trTitle') })}
    <p class="hint">${t('trHint')}</p>
    ${tpls.length ? `<h2 class="list-h">${t('workouts')}</h2>${tpls.map(trashCard).join('')}` : ''}
    ${ses.length ? `<h2 class="list-h">${t('trHist')}</h2>${ses.map(trashCard).join('')}<p class="hint">${t('trHistHint')}</p>` : ''}
    ${lost.length ? `<h2 class="list-h">${t('trLost')}</h2><p class="hint">${t('trLostHint')}</p>${lost.map(lostCard).join('')}` : ''}
    <div class="list-card"><button class="list-row danger" data-a="trEmpty">${icon('trash')}<span class="lr-main">${t('trEmpty')}</span></button></div>`;
}, { tab: 'home' });

A.trBack = async (el) => {
  el.disabled = true;
  const d = await restoreTrash(el.dataset.id);
  render();
  if (d) backToast(d);
};
A.trBuild = async (el) => {
  el.disabled = true;
  const d = await rebuildTpl(el.dataset.id);
  render();
  if (d) backToast(d);
};
A.trBackDel = async (el) => {
  const e = trashItems().find((x) => x.id === el.dataset.id);
  if (!e) return;
  const ok = await confirmDialog({ title: t('trDeleteQ'), text: t('trDeleteText', { name: e.data.name }), ok: t('delete'), danger: true });
  if (!ok) return;
  await dropTrash(e.id);
  render();
};
A.trBuildDel = async (el) => {
  const x = lostTpls().find((l) => l.ref === el.dataset.id);
  if (!x) return;
  const ok = await confirmDialog({ title: t('trDeleteQ'), text: t('trLostDelText', { name: x.s.name }), ok: t('delete'), danger: true });
  if (!ok) return;
  await dropLost(x.ref);
  render();
};
A.trEmpty = async () => {
  const ok = await confirmDialog({ title: t('trEmptyQ'), text: t('trEmptyText'), ok: t('delete'), danger: true });
  if (!ok) return;
  await emptyTrash();
  render();
};
