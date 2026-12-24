// Routes (1.33.0): de lijn bij een training, wie hem mag zien, en je bewaarde routes met al je tijden.
import { S, putSession } from '../store.js';
import { A, registerView, render, back, route } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, fmtDate, fmtNum, fmtBig } from '../util.js';
import { sportOf, sportName, distText, paceText, cardioDur, fmtClock } from '../plan.js';
import { navBar, notFound } from './shared.js';
import { actionSheet, confirmDialog, promptText, toast } from '../ui.js';
import * as cloud from '../cloud.js';
import * as fr from '../friends.js';
import * as R from '../routes.js';

const kmText = (km) => `${fmtNum(Math.round(km * 100) / 100)} km`;
const nTimes = (n) => (n === 1 ? t('rouTimes1') : t('rouTimesN', { n }));
const SHARE_TXT = { none: ['rouNone', 'lock'], trim: ['rouTrim', 'users'], full: ['rouFull', 'users'] };

// ---------- Bij een training ----------
// own = eigen training. Bij een vriend is s.route al wat die vriend deelt; whole = met begin- en eindpunt.
export function routeCard(s, own, whole) {
  if (!R.hasRoute(s)) return '';
  const label = esc(t('rouAria', { km: distText(sportOf(s), s.dist || R.lineInfo(s.route).len) }));
  if (!own) {
    return `<div class="card rou-card">${R.routeSvg(s.route, { dots: !!whole, label })}${whole ? '' : `<p class="rou-note">${t('rouFriendCut')}</p>`}</div>`;
  }
  const locks = fr.canHide();
  const seen = locks ? fr.routeSeen(s) : 'none';
  const rows = [nameRow(s), locks ? whoRow(s, seen) : ''].join('');
  return `<div class="card rou-card">${R.routeSvg(s.route, { cut: seen === 'trim' ? s.routeCut : null, label })}
    ${seen === 'trim' ? `<p class="rou-note">${t('rouCutHint', { m: fmtBig(Math.round((R.lineInfo(s.route).len - R.lineInfo(s.routeCut).len) / 10) * 10) })}</p>` : ''}${rows ? `<div class="rou-rows">${rows}</div>` : ''}</div>`;
}

function nameRow(s) {
  if (!R.canSave(s)) return '';
  const r = R.savedFor(s);
  if (r) {
    const list = R.routeTimes(r);
    const same = list.filter((x) => sportOf(x) === sportOf(s));
    const nr = same.filter((x) => x.start <= s.start).length;
    const best = R.bestIds(list).has(s.id);
    return `<button class="list-row" data-a="go" data-to="route/${esc(r.id)}">${icon('route')}<span class="lr-main">${esc(r.name)}<small>${esc(t('rouNth', { n: nr }))}${best ? ` · <b class="rou-best">${t('rouFastest')}</b>` : ''}</small></span>${icon('chevR', 'sm muted')}</button>`;
  }
  const n = R.timesOn(s.route, (sp) => sp === sportOf(s)).length;
  return `<button class="list-row" data-a="rouSave" data-id="${esc(s.id)}">${icon('plus')}<span class="lr-main">${t('rouSave')}<small>${esc(n > 1 ? t('rouSaveN', { n }) : t('rouSaveSub'))}</small></span></button>`;
}

function whoRow(s, seen) {
  const chosen = fr.routeShare();
  const [k, ic] = SHARE_TXT[seen];
  const dist = fr.isHidden(s.hide, 'dist');
  const sub = !chosen && seen === 'none' ? 'rouNotChosen' : seen === 'none' && dist ? 'rouDistHidden' : k;
  return `<button class="list-row" data-a="rouWho" data-id="${esc(s.id)}">${icon(ic, seen === 'none' ? '' : 'muted')}<span class="lr-main">${t('rouWho')}<small>${t(sub)}</small></span>${icon('chevR', 'sm muted')}</button>`;
}

// ---------- Wie mag je routes zien? ----------
export const routeShareText = () => t(fr.routeShare() ? SHARE_TXT[fr.routeShare()][0] : 'rouNotChosen');
export async function pickRouteShare(first) {
  const cur = fr.routeShare();
  const v = await actionSheet({
    title: t('rouShareQ'),
    sub: t(first ? 'rouShareFirst' : 'rouShareSub'),
    options: [
      { label: t('rouNone'), sub: t('rouNoneSub'), value: 'none', icon: 'lock', checked: cur === 'none' },
      { label: t('rouTrim'), sub: t('rouTrimSub'), value: 'trim', icon: 'users', checked: cur === 'trim' },
      { label: t('rouFull'), sub: t('rouFullSub'), value: 'full', icon: 'route', checked: cur === 'full' },
    ],
  });
  if (!v || v === cur) return v;
  try {
    await fr.setRouteShare(v);
    toast(t(v === 'none' ? 'rouSetNone' : v === 'trim' ? 'rouSetTrim' : 'rouSetFull'), v === 'none' ? 'lock' : 'check');
  } catch (e) {
    toast(cloud.errorText(e), 'warn');
  }
  render();
  return v;
}
A.rouShare = () => pickRouteShare();

// Na de eerste route één keer vanzelf vragen. Wie wegklikt vindt de vraag terug bij de training en in Account.
const askedKey = () => 'gymbie-route-asked-' + cloud.myId();
export async function askRouteShare() {
  try { if (localStorage.getItem(askedKey())) return; } catch (e) { return; }
  if (fr.F.profile === undefined) await fr.loadAll().catch(() => {});
  if (!fr.F.profile || fr.routeShare() || !fr.friendIds().length) return;
  if (S.active || route.name === 'workout' || document.querySelector('.sheet-wrap, .dlg-wrap')) return;
  try { localStorage.setItem(askedKey(), '1'); } catch (e) { /* privémodus */ }
  pickRouteShare(true);
}

A.rouWho = async (el) => {
  const s = S.sessions.find((x) => x.id === el.dataset.id);
  if (!s) return;
  if (fr.isHidden(s.hide, 'dist')) { toast(t('rouDistHiddenLong'), 'lock'); return; }
  if (!fr.routeShare()) { await pickRouteShare(true); return; }
  const std = fr.routeShare();
  const seen = fr.routeSeen(s);
  const way = std === 'full' ? 'full' : 'trim';
  const v = await actionSheet({
    title: t('rouWhoQ'),
    options: [
      { label: t('rouNone'), value: 'me', icon: 'lock', checked: seen === 'none' },
      { label: t(SHARE_TXT[way][0]), value: 'friends', icon: 'users', checked: seen !== 'none' },
      { label: t('rouAll'), sub: t('rouAllNow', { what: routeShareText() }), value: 'all', icon: 'sliders' },
    ],
  });
  if (v === 'all') { await pickRouteShare(); return; }
  if (!v) return;
  if (v === 'friends' && way === 'trim' && !s.routeCut) { toast(t('rouTooShort'), 'lock'); return; }
  const cur = S.sessions.find((x) => x.id === s.id);
  if (!cur) return;
  const h = fr.routeHide(cur.hide, v === 'friends');
  const n = { ...cur };
  if (h) n.hide = h; else delete n.hide;
  putSession(n);
  toast(t(v === 'me' ? 'rouNowMe' : way === 'full' ? 'rouNowFull' : 'rouNowTrim'), v === 'me' ? 'lock' : 'check');
  render();
};

// ---------- Route bewaren ----------
A.rouSave = async (el) => {
  const s = S.sessions.find((x) => x.id === el.dataset.id);
  if (!s || !R.canSave(s)) return;
  // Staat er al een met de hand ingevoerde route van deze lengte? Dan kan de lijn daarbij.
  const km = (s.dist || R.lineInfo(s.route).len) / 1000;
  const near = R.savedRoutes().filter((r) => !r.line && (r.sport === sportOf(s) || r.sport === 'both') && Math.abs(r.km - km) <= Math.max(0.3, km * 0.1));
  let id = null;
  if (near.length) {
    const v = await actionSheet({
      title: t('rouSave'),
      options: [{ label: t('rouNew'), value: 'new', icon: 'plus' }, ...near.slice(0, 4).map((r) => ({ label: r.name, sub: t('rouAttach', { km: kmText(r.km) }), value: r.id, icon: 'route' }))],
    });
    if (!v) return;
    if (v !== 'new') id = v;
  }
  let name = '';
  if (!id) {
    name = await promptText({ title: t('rouNameQ'), text: t('rouNameText'), placeholder: t('enRoutePh'), ok: t('save') });
    if (!name) return;
  }
  const r = await R.saveRoute(s, name, id);
  toast(t('rouSaved', { name: r.name }), 'check');
  render();
};

// ---------- Eén route met al je tijden ----------
registerView('route', (id) => {
  const r = R.routeById(id);
  if (!r) return notFound();
  const list = R.routeTimes(r);
  const best = R.bestIds(list);
  const mixed = new Set(list.map(sportOf)).size > 1;
  const row = (s) => {
    const dur = cardioDur(s);
    return `<button class="list-row rou-time" data-a="openSession" data-id="${esc(s.id)}"><span class="lr-main"><span class="cap-first">${esc(fmtDate(s.start, true))}</span><small>${esc([mixed ? sportName(sportOf(s)) : '', s.dist ? distText(sportOf(s), s.dist) : '', s.hr ? s.hr + ' bpm' : ''].filter(Boolean).join(' · '))}</small></span>
      <span class="rou-val"><b>${esc(fmtClock(dur))}</b><small>${best.has(s.id) ? icon('trophy', 'xs') + ' ' : ''}${esc(paceText(sportOf(s), s.dist, dur))}</small></span>${icon('chevR', 'sm muted')}</button>`;
  };
  return `${navBar({ title: r.name, backTo: 'routes', right: `<button class="icon-btn" data-a="rouMenu" data-id="${esc(r.id)}" aria-label="${t('more')}">${icon('more')}</button>` })}
    ${r.line ? `<div class="card rou-card">${R.routeSvg(r.line, { label: esc(t('rouAria', { km: kmText(r.km) })) })}</div>` : ''}
    <p class="hint center">${esc([kmText(r.km), r.line ? nTimes(list.length) : ''].filter(Boolean).join(' · '))}</p>
    ${r.line ? `<h2 class="list-h">${t('rouYourTimes')}</h2>${list.length ? `<div class="list-card">${list.map(row).join('')}</div>` : `<p class="muted center pad">${t('rouNoTimes')}</p>`}
    ${best.size ? `<p class="hint">${icon('trophy', 'xs')} ${t('rouBestHint')}</p>` : ''}` : `<p class="hint">${t('rouNoLine')}</p>`}`;
}, { tab: 'history' });

A.rouMenu = async (el) => {
  const r = R.routeById(el.dataset.id);
  if (!r) return;
  const v = await actionSheet({ title: r.name, options: [{ label: t('rouRename'), value: 'name', icon: 'note' }, { label: t('rouDelete'), value: 'del', icon: 'trash', danger: true }] });
  if (v === 'name') {
    const name = await promptText({ title: t('rouRename'), value: r.name, ok: t('save') });
    if (name) { await R.renameRoute(r.id, name); render(); }
  } else if (v === 'del') {
    if (!await confirmDialog({ title: t('enRouteDelQ'), text: t('rouDeleteText'), ok: t('delete'), danger: true })) return;
    await R.deleteRoute(r.id);
    back('routes');
  }
};

// ---------- Al je routes ----------
registerView('routes', () => {
  const saved = [...R.savedRoutes()].sort((a, b) => a.km - b.km);
  const again = R.repeats();
  const total = S.sessions.filter(R.hasRoute).length;
  const thumb = (line) => (line ? R.routeSvg(line, { thumb: true, w: 48 }) : `<span class="rou-thumb none">${icon('route')}</span>`);
  return `${navBar({ title: t('enRoutes'), backTo: 'history' })}
    ${saved.length ? `<div class="list-card">${saved.map((r) => `<button class="list-row" data-a="go" data-to="route/${esc(r.id)}">${thumb(r.line)}<span class="lr-main">${esc(r.name)}<small>${esc([kmText(r.km), r.line ? nTimes(R.routeTimes(r).length) : ''].filter(Boolean).join(' · '))}</small></span>${icon('chevR', 'sm muted')}</button>`).join('')}</div>`
    : `<div class="card empty">${icon('route', 'lg')}<h3>${t('enNoRoutesYet')}</h3><p class="muted">${t(total ? 'rouEmpty' : 'rouEmptyNone')}</p></div>`}
    ${again.length ? `<h2 class="list-h">${t('rouAgain')}</h2><div class="list-card">${again.map((g) => `<button class="list-row" data-a="openSession" data-id="${esc(g[0].id)}">${thumb(g[0].route)}<span class="lr-main">${esc(distText(sportOf(g[0]), g[0].dist || R.lineInfo(g[0].route).len))}<small>${esc(`${sportName(sportOf(g[0]))} · ${nTimes(g.length)}`)}</small></span>${icon('chevR', 'sm muted')}</button>`).join('')}</div><p class="hint">${t('rouAgainHint')}</p>` : saved.length ? `<p class="hint">${t('rouMore')}</p>` : ''}`;
}, { tab: 'history' });

// Route wissen bij een training (uit het menu van de training)
export async function wipeRoute(s) {
  if (!await confirmDialog({ title: t('rouWipeQ'), text: t('rouWipeText'), ok: t('rouWipe'), danger: true })) return;
  await R.clearRoute(s);
  toast(t('rouWiped'));
  render();
}
