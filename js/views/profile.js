// Profiel: volume per week, spiergroepen, lichaamsgewicht, instellingen, gyms, back-up.
import { S, persist, exportData, replaceAll } from '../store.js';
import { A, IN, CH, registerView, render, go } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, uid, fmtNum, parseNum, fmtBig, fmtDate, relDay, isoWeek, weekStart, addDays, todayStr, dateStrToTs, fmtRest } from '../util.js';
import { weekSeries, muscleSets, invalidateEx, ensureLibrary } from '../logic.js';
import { navBar, muscleLabel, pickRest, pickMinSec } from './shared.js';
import { columnChart, lineChart } from '../charts.js';
import { statTiles } from './history.js';
import { themeSummary } from './colors.js';
import { actionSheet, confirmDialog, promptText, toast, openSheet } from '../ui.js';
import * as cloud from '../cloud.js';
import * as push from '../push.js';
import { isIOS, isAndroid } from '../device.js';
import { showInstallRow } from '../install.js';
import { geoOk, locOf, autoOn, forgetGym } from '../gymloc.js';
import { cardioSports, cardioWeeks, sportName } from '../plan.js';
import { enduOn, enduSet, setEnduMode } from '../endu.js';
import { garminSub } from './garmin.js';
import { trashRow } from './trash.js';

// Het versienummer staat in js/changelog.js (samen met de lijst "Wat is er nieuw")
import { VERSION } from '../changelog.js';
export { VERSION };

let wkMetric = 'sets';
let mWeek = weekStart(Date.now());
let cdSp = null; // sport in de cardiografiek

// Cardio: kilometers per week per sport (alleen als je cardio hebt gelogd)
function cardioCard() {
  const sports = cardioSports();
  if (!sports.length) return '';
  if (!sports.includes(cdSp)) cdSp = sports[0];
  const wk = cardioWeeks(10, cdSp);
  const bars = wk.map((w) => ({
    label: String(isoWeek(w.ws)),
    value: w.km,
    tip: `<b>${esc(fmtNum(w.km))} km</b><span>${esc(t('weekN', { n: isoWeek(w.ws) }))} · ${w.n}×</span>`,
  }));
  const cur = wk[wk.length - 1];
  return `<div class="card">
      <div class="card-head"><h3>${t('cdPerWeek')}</h3>${sports.length > 1
        ? `<div class="seg small inline">${sports.map((sp) => `<button class="${sp === cdSp ? 'on' : ''}" data-a="cdStatSport" data-s="${sp}" aria-label="${esc(sportName(sp))}">${icon(sp, 'sm')}</button>`).join('')}</div>`
        : `<span class="muted small cd-one">${icon(cdSp, 'sm')} ${esc(sportName(cdSp))}</span>`}</div>
      <p class="chart-title muted small">${esc(t('cdKmPerWeek', { sport: sportName(cdSp) }))}</p>
      ${columnChart({ bars })}
      <p class="hint">${esc(t('cdThisWeek', { km: fmtNum(cur.km), n: cur.n }))}</p>
    </div>`;
}
A.cdStatSport = (el) => { cdSp = el.dataset.s; render(); };

function bodyweightCard() {
  const bw = [...S.bodyweight].sort((a, b) => a.t - b.t);
  const last = bw[bw.length - 1];
  const prev = bw[bw.length - 2];
  const delta = last && prev ? Math.round((last.kg - prev.kg) * 10) / 10 : null;
  return `<div class="card tap" data-a="go" data-to="bodyweight">
    <div class="card-head"><h3>${icon('scale', 'sm')} ${t('bodyweight')}</h3>${icon('chevR', 'sm muted')}</div>
    ${last ? `<div class="bw-big"><b>${fmtNum(last.kg)}</b> kg ${delta != null ? `<span class="muted small">${delta > 0 ? '+' : ''}${fmtNum(delta)} kg ${t('sinceLast')}</span>` : ''}</div>
      <div class="muted small">${esc(fmtDate(last.t, true))}</div>` : `<p class="muted small">${t('bwEmpty')}</p>`}
  </div>`;
}

// ---------- Meldingen ----------
function notifSection() {
  const st = push.state();
  const n = push.notif();
  let rows;
  if (st === 'login') {
    rows = `<button class="list-row" data-a="go" data-to="account">${icon('bell')}<span class="lr-main">${t('notifMain')}<small>${t('notifLogin')}</small></span>${icon('chevR', 'sm muted')}</button>`;
  } else if (st !== 'on' && st !== 'off') {
    const msg = { install: 'notifInstall', unsupported: 'notifUnsupported', denied: 'notifDenied' }[st];
    rows = `<div class="list-row">${icon('bell')}<span class="lr-main">${t('notifMain')}<small>${t(msg)}</small></span></div>`;
  } else {
    const on = st === 'on';
    rows = `<button class="list-row" data-a="notifToggle">${icon('bell')}<span class="lr-main">${t('notifMain')}<small>${t(on ? 'notifOnSub' : 'notifOffSub')}</small></span><span class="switch ${on ? 'on' : ''}"></span></button>`;
    if (on) {
      const same = n.pause && n.doom && n.pauseSec === n.doomSec;
      const pv = push.doomPreview(n.doomSec);
      const workout = `<button class="list-row" data-a="notifRest">${icon('timer')}<span class="lr-main">${t('notifRest')}<small>${t('notifRestSub')}</small></span><span class="switch ${n.rest ? 'on' : ''}"></span></button>
        <button class="list-row" data-a="notifPause">${icon('clock')}<span class="lr-main">${t('notifPause')}<small>${t('notifPauseSub', { min: push.minText(n.pauseSec) })}</small></span><span class="switch ${n.pause ? 'on' : ''}"></span></button>
        ${n.pause ? `<button class="list-row sub" data-a="notifPauseTime">${icon('sliders')}<span class="lr-main">${t('notifPauseAfter')}</span><span class="muted">${fmtRest(n.pauseSec)}</span>${icon('chevR', 'sm muted')}</button>` : ''}
        <button class="list-row" data-a="notifDoom">${icon('phone')}<span class="lr-main">${t('notifDoom')}<small>${t('notifDoomSub')}</small></span><span class="switch ${n.doom ? 'on' : ''}"></span></button>
        ${n.doom ? `<button class="list-row sub" data-a="notifDoomTime">${icon('sliders')}<span class="lr-main">${t('notifDoomAfter')}${same ? `<small>${t('notifDoomSame')}</small>` : ''}</span><span class="muted">${fmtRest(n.doomSec)}</span>${icon('chevR', 'sm muted')}</button>
        <button class="list-row sub" data-a="notifDoomText">${icon('note')}<span class="lr-main">${t('notifDoomText')}<small>${t(n.doomTitle || n.doomBody ? 'notifDoomOwn' : 'notifDoomStd')}</small></span>${icon('chevR', 'sm muted')}</button>
        <div class="list-row sub col"><span class="muted small">${t('notifPreview')}</span>${notifBubble(pv)}</div>
        <button class="list-row sub" data-a="notifDoomTest">${icon('send')}<span class="lr-main">${t('notifDoomTest')}<small>${t('notifTestSub')}</small></span></button>` : ''}`;
      const social = `<button class="list-row" data-a="notifComment">${icon('chat')}<span class="lr-main">${t('notifComments')}<small>${t('notifCommentsSub')}</small></span><span class="switch ${n.comment ? 'on' : ''}"></span></button>
        <button class="list-row" data-a="notifKudos">${icon('thumb')}<span class="lr-main">${t('notifKudos')}<small>${t('notifKudosSub')}</small></span><span class="switch ${n.kudos ? 'on' : ''}"></span></button>
        <button class="list-row" data-a="notifFriend">${icon('users')}<span class="lr-main">${t('notifFriend')}<small>${t('notifFriendSub')}</small></span><span class="switch ${n.friend ? 'on' : ''}"></span></button>
        <button class="list-row" data-a="notifThread">${icon('chat')}<span class="lr-main">${t('notifThread')}<small>${t('notifThreadSub')}</small></span><span class="switch ${n.thread ? 'on' : ''}"></span></button>`;
      const app = `<button class="list-row" data-a="notifUpdate">${icon('refresh')}<span class="lr-main">${t('notifUpdate')}<small>${t('notifUpdateSub')}</small></span><span class="switch ${n.update ? 'on' : ''}"></span></button>`;
      rows += `<button class="list-row" data-a="notifTest">${icon('send')}<span class="lr-main">${t('notifTest')}<small>${t('notifTestSub')}</small></span></button>`;
      const hint = `<p class="hint">${t('notifHint')}</p>`;
      return `<h2 class="list-h">${t('notifications')}</h2><div class="list-card">${rows}</div>
        <h2 class="list-h">${t('notifWorkoutH')}</h2><div class="list-card">${workout}</div>
        <h2 class="list-h">${t('notifFriendsH')}</h2><div class="list-card">${social}</div>
        <h2 class="list-h">${t('notifAppH')}</h2><div class="list-card">${app}</div>${hint}`;
    }
  }
  const hint = st === 'on' || st === 'off' ? `<p class="hint">${t('notifHint')}</p>` : '';
  return `<h2 class="list-h">${t('notifications')}</h2><div class="list-card">${rows}</div>${hint}`;
}

// Zo ziet de melding eruit op je vergrendelscherm
function notifBubble(m) {
  return `<div class="notif-bubble"><img src="icons/icon-192.png" alt=""><div class="nb-main"><div class="nb-top"><b>${esc(m.title)}</b><small>${t('agoNow')}</small></div><span>${esc(m.body)}</span></div></div>`;
}

let notifBusy = false;
A.notifToggle = async () => {
  if (notifBusy) return;
  notifBusy = true;
  try {
    if (push.state() === 'on') {
      await push.disablePush();
    } else {
      await push.enablePush();
      toast(t('notifEnabled'), 'bell');
    }
  } catch (e) {
    const c = e && e.code;
    if (c === 'denied') toast(t('notifDenied'), 'bell');
    else if (c === 'unavailable') toast(t('notifUnavailable'), 'bell');
    else if (c === 'offline') toast(t('errOffline'));
    else toast(t('notifFailed'), 'bell');
  } finally {
    notifBusy = false;
    render();
  }
};
A.notifRest = () => { push.setNotif({ rest: !push.notif().rest }); push.syncTimers(true); render(); };
A.notifPause = () => { push.setNotif({ pause: !push.notif().pause }); push.syncTimers(true); render(); };
A.notifPauseTime = async () => {
  const v = await pickMinSec({ title: t('notifPauseAfter'), sub: t('notifTimeSub'), value: push.notif().pauseSec });
  if (v) { push.setNotif({ pauseSec: v }); push.syncTimers(true); render(); }
};
A.notifDoom = () => { push.setNotif({ doom: !push.notif().doom }); push.syncTimers(true); render(); };
A.notifDoomTime = async () => {
  const v = await pickMinSec({ title: t('notifDoomAfter'), sub: t('notifTimeSub'), value: push.notif().doomSec });
  if (v) { push.setNotif({ doomSec: v }); push.syncTimers(true); render(); }
};
A.notifComment = () => { push.setNotif({ comment: !push.notif().comment }); push.syncPrefs(); render(); };
A.notifKudos = () => { push.setNotif({ kudos: !push.notif().kudos }); push.syncPrefs(); render(); };
A.notifFriend = () => { push.setNotif({ friend: !push.notif().friend }); push.syncPrefs(); render(); };
A.notifThread = () => { push.setNotif({ thread: !push.notif().thread }); push.syncPrefs(); render(); };
A.notifUpdate = () => { push.setNotif({ update: !push.notif().update }); push.syncPrefs(); render(); };

async function sendTestWith(el, custom) {
  el.disabled = true;
  try {
    await push.sendTest(custom);
    toast(t('notifTestSent'), 'send');
  } catch (e) {
    toast(e && e.code === 'offline' ? t('errOffline') : e && e.code === 'unavailable' ? t('notifUnavailable') : t('notifFailed'), 'bell');
  } finally {
    setTimeout(() => { el.disabled = false; }, 3000);
  }
}
A.notifTest = (el) => sendTestWith(el);
A.notifDoomTest = (el) => sendTestWith(el, push.doomPreview(push.notif().doomSec));

// Tekst van de Doomscroll-melding: titel + tekst, met invullers en een live voorbeeld
let doomField = 'body';
function doomEditorHTML() {
  const n = push.notif();
  const tpl = push.doomTemplate();
  const chips = [['{min}', 'doomVarMin'], [t('doomVarNextTok'), 'doomVarNext'], [t('doomVarExTok'), 'doomVarEx']];
  return `<div class="as-title">${t('notifDoomText')}</div>
    <div class="doom-ed">
      <label class="field"><span>${t('doomTitleL')}</span><input id="doom-title" maxlength="80" value="${esc(tpl.title)}" data-in="doomEdit" data-f="title" autocomplete="off"></label>
      <label class="field"><span>${t('doomBodyL')}</span><textarea id="doom-body" class="in" rows="3" maxlength="200" data-in="doomEdit" data-f="body">${esc(tpl.body)}</textarea></label>
      <div class="doom-vars"><span class="muted small">${t('doomVarsL')}</span>${chips.map(([tok, k]) => `<button class="chip" data-a="doomVar" data-tok="${esc(tok)}" title="${esc(t(k))}">${esc(tok)}</button>`).join('')}</div>
      <p class="hint">${chips.map(([tok, k]) => `<b>${esc(tok)}</b> ${esc(t(k))}`).join(' · ')}</p>
      <span class="muted small">${t('notifPreview')}</span>
      <div data-doom-preview>${notifBubble(push.doomPreview(n.doomSec))}</div>
    </div>
    <div class="pick-btns"><button class="btn secondary" data-a="doomReset">${t('doomReset')}</button><button class="btn primary" data-a="closeSheet">${t('done')}</button></div>`;
}
const refreshDoomPreview = () => {
  const box = document.querySelector('[data-doom-preview]');
  if (box) box.innerHTML = notifBubble(push.doomPreview(push.notif().doomSec));
};
A.notifDoomText = () => {
  doomField = 'body';
  openSheet(doomEditorHTML(), { cls: 'as doom-sheet', onClose: () => { push.syncTimers(true); render(); } });
};
IN.doomEdit = (el) => {
  doomField = el.dataset.f;
  const def = el.dataset.f === 'title' ? t('doomDefTitle') : t('doomDefBody');
  const v = el.value;
  // Gelijk aan de standaardtekst = niets eigens bewaren (dan volgt hij de taal van de app)
  push.setNotif(el.dataset.f === 'title' ? { doomTitle: v.trim() === def ? '' : v } : { doomBody: v.trim() === def ? '' : v });
  refreshDoomPreview();
};
document.addEventListener('focusin', (e) => {
  if (e.target && e.target.dataset && e.target.dataset.in === 'doomEdit') doomField = e.target.dataset.f;
});
A.doomVar = (el) => {
  const input = document.getElementById(doomField === 'title' ? 'doom-title' : 'doom-body');
  if (!input) return;
  const tok = el.dataset.tok;
  const s = input.selectionStart != null ? input.selectionStart : input.value.length;
  const e = input.selectionEnd != null ? input.selectionEnd : s;
  const before = input.value.slice(0, s);
  const sep = before && !/\s$/.test(before) ? ' ' : '';
  input.value = (before + sep + tok + input.value.slice(e)).slice(0, +input.maxLength || 200);
  const pos = Math.min(input.value.length, before.length + sep.length + tok.length);
  input.focus();
  try { input.setSelectionRange(pos, pos); } catch (err) { /* geen selectie */ }
  IN.doomEdit(input);
};
A.doomReset = () => {
  push.setNotif({ doomTitle: '', doomBody: '' });
  const ti = document.getElementById('doom-title');
  const bo = document.getElementById('doom-body');
  if (ti) ti.value = t('doomDefTitle');
  if (bo) bo.value = t('doomDefBody');
  refreshDoomPreview();
};

registerView('profile', () => {
  push.prefetchKey();
  const series = weekSeries(10, wkMetric);
  const bars = series.map((w) => ({
    label: String(isoWeek(w.ws)),
    value: w.value,
    tip: `<b>${esc(wkMetric === 'kg' ? fmtBig(w.value) + ' kg' : w.value + ' sets')}</b><span>${esc(t('weekN', { n: isoWeek(w.ws) }))} · ${esc(fmtDate(w.ws))}</span>`,
  }));
  const ms = muscleSets(mWeek);
  const max = Math.max(1, ...ms.map((m) => m.sets));
  const isThis = mWeek === weekStart(Date.now());
  const lastBackup = S.settings.lastBackup;
  return `<header class="big-head"><h1>${t('tabProfile')}</h1></header>
    ${statTiles()}
    <div class="card">
      <div class="card-head"><h3>${t('perWeek')}</h3><div class="seg small inline"><button class="${wkMetric === 'sets' ? 'on' : ''}" data-a="wkMetric" data-m="sets">sets</button><button class="${wkMetric === 'kg' ? 'on' : ''}" data-a="wkMetric" data-m="kg">kg</button></div></div>
      <p class="chart-title muted small">${wkMetric === 'kg' ? t('perWeekKg') : t('perWeekSets')}</p>
      ${columnChart({ bars })}
    </div>
    <div class="card">
      <div class="card-head"><h3>${t('muscleGroups')}</h3><div class="week-nav"><button class="icon-btn" data-a="mWeek" data-d="-1">${icon('chevL', 'sm')}</button><span>${isThis ? t('thisWeek') : t('weekN', { n: isoWeek(mWeek) })}</span><button class="icon-btn" data-a="mWeek" data-d="1" ${isThis ? 'disabled' : ''}>${icon('chevR', 'sm')}</button></div></div>
      ${ms.length ? `<div class="hbars">${ms.map((m) => `<div class="hb-row"><span class="hb-label">${muscleLabel(m.muscle)}</span><div class="hb-track"><div class="hb-fill" style="width:${(m.sets / max) * 100}%"></div></div><span class="hb-val">${m.sets}</span></div>`).join('')}</div><p class="hint">${t('muscleHint')}</p>` : `<p class="muted small">${t('noSetsWeek')}</p>`}
    </div>
    ${cardioCard()}
    ${bodyweightCard()}
    <h2 class="list-h">${t('account')}</h2>
    <div class="list-card">
      <button class="list-row" data-a="go" data-to="account">${icon('cloud')}<span class="lr-main">${cloud.loggedIn() ? esc(cloud.userEmail()) : t('accountLogin')}<small data-sync-status>${esc(cloud.loggedIn() ? cloud.statusText() : t('accountLoginSub'))}</small></span>${icon('chevR', 'sm muted')}</button>
    </div>
    <div class="list-card">
      <button class="list-row" data-a="go" data-to="settings">${icon('gear')}<span class="lr-main">${t('settings')}<small>${t('settingsSub')}</small></span>${icon('chevR', 'sm muted')}</button>
      <button class="list-row" data-a="go" data-to="whatsnew">${icon('star')}<span class="lr-main">${t('whatsNew')}<small>Gymbie ${VERSION}</small></span>${icon('chevR', 'sm muted')}</button>
      ${trashRow()}
      ${showInstallRow() ? `<button class="list-row" data-a="installHelp">${icon('info')}<span class="lr-main">${t('installHelp')}</span>${icon('chevR', 'sm muted')}</button>` : ''}
      ${isAndroid ? `<button class="list-row" data-a="fbReport">${icon('chat')}<span class="lr-main">${t('fbReport')}<small>${t('fbReportSub')}</small></span>${icon('chevR', 'sm muted')}</button>` : ''}
    </div>
    ${!cloud.loggedIn() && !(lastBackup && Date.now() - lastBackup < 14 * 864e5) ? `<p class="hint">${t('backupHintProfile')}</p>` : ''}
    <p class="muted center small pad">Gymbie ${VERSION}</p>`;
}, { tab: 'profile' });

// Alle instellingen op één eigen scherm (1.20.0), zodat Profiel rustig blijft
registerView('settings', () => {
  const lastBackup = S.settings.lastBackup;
  return `${navBar({ title: t('settings'), backTo: 'profile' })}
    <h2 class="list-h">${t('setGeneral')}</h2>
    <div class="list-card">
      <button class="list-row" data-a="go" data-to="colors">${icon('palette')}<span class="lr-main">${t('thColors')}<small>${themeSummary()}</small></span>${icon('chevR', 'sm muted')}</button>
      <div class="list-row"><span class="ic-wrap">${icon('globe')}</span><span class="lr-main">${t('language')}</span><div class="seg small inline"><button class="${S.settings.lang === 'nl' ? 'on' : ''}" data-a="setLang" data-l="nl">NL</button><button class="${S.settings.lang === 'en' ? 'on' : ''}" data-a="setLang" data-l="en">EN</button></div></div>
    </div>
    <h2 class="list-h">${t('setGym')}</h2>
    <div class="list-card">
      <button class="list-row" data-a="go" data-to="gyms">${icon('pin')}<span class="lr-main">${t('gyms')}</span><span class="muted">${S.gyms.length}</span>${icon('chevR', 'sm muted')}</button>
      <button class="list-row" data-a="go" data-to="import">${icon('upload')}<span class="lr-main">${t('importSchedule')}</span>${icon('chevR', 'sm muted')}</button>
      <button class="list-row" data-a="togglePrevGym">${icon('pin')}<span class="lr-main">${t('prevByGym')}<small>${t('prevByGymSub')}</small></span><span class="switch ${S.settings.prevByGym ? 'on' : ''}"></span></button>
      <button class="list-row" data-a="setRest">${icon('timer')}<span class="lr-main">${t('defaultRest')}</span><span class="muted">${fmtRest(S.settings.rest)}</span></button>
      <button class="list-row" data-a="setStep">${icon('sliders')}<span class="lr-main">${t('defaultStep')}</span><span class="muted">${fmtNum(S.settings.step)} kg</span></button>
      <button class="list-row" data-a="toggleWake">${icon('phone')}<span class="lr-main">${t('keepAwake')}</span><span class="switch ${S.settings.wakeLock ? 'on' : ''}"></span></button>
    </div>
    <h2 class="list-h">${t('setEndu')}</h2>
    <div class="list-card">
      <button class="list-row" data-a="toggleEndu">${icon('route')}<span class="lr-main">${t('enduSetting')}<small>${t('enduSettingSub')}</small></span><span class="switch ${enduOn() ? 'on' : ''}"></span></button>
      <button class="list-row" data-a="go" data-to="garmin">${icon('watch')}<span class="lr-main">Garmin<small>${esc(garminSub())}</small></span>${icon('chevR', 'sm muted')}</button>
    </div>
    ${notifSection()}
    <h2 class="list-h">${t('backup')}</h2>
    <div class="list-card">
      <button class="list-row" data-a="backupExport">${icon('download')}<span class="lr-main">${t('backupMake')}<small>${lastBackup ? t('lastBackup', { when: relDay(lastBackup) }) : t('neverBackup')}</small></span>${icon('chevR', 'sm muted')}</button>
      <label class="list-row">${icon('share')}<span class="lr-main">${t('backupRestore')}</span>${icon('chevR', 'sm muted')}<input type="file" class="vh" accept=".json,application/json" data-ch="backupImport"></label>
    </div>
    ${lastBackup && Date.now() - lastBackup < 14 * 864e5 ? '' : `<p class="hint">${t('backupHint')}</p>`}
    <div class="list-card">
      <button class="list-row danger" data-a="wipeAll">${icon('trash')}<span class="lr-main">${t('wipeAll')}</span></button>
    </div>
    <p class="muted center small pad">Gymbie ${VERSION}</p>`;
}, { tab: 'profile' });

A.wkMetric = (el) => { wkMetric = el.dataset.m; render(); };
A.mWeek = (el) => {
  const n = weekStart(addDays(mWeek, +el.dataset.d * 7 + 1));
  if (n > weekStart(Date.now())) return;
  mWeek = n;
  render();
};
A.setLang = (el) => {
  S.settings.lang = el.dataset.l;
  document.documentElement.lang = S.settings.lang;
  persist('settings');
  push.syncPrefs(); // taal van meldingen over reacties en kudos
  push.syncTimers(true);
  render();
};
A.togglePrevGym = () => { S.settings.prevByGym = !S.settings.prevByGym; persist('settings'); render(); };
A.toggleWake = () => { S.settings.wakeLock = !S.settings.wakeLock; persist('settings'); render(); };
A.toggleEndu = async () => {
  const on = !enduOn();
  await enduSet({ on });
  if (!on) setEnduMode(false);
  render();
  if (on) toast(t('enduOnToast'), 'check');
};
A.setRest = async () => {
  const sec = await pickRest(S.settings.rest, t('defaultRest'));
  if (sec) { S.settings.rest = sec; persist('settings'); render(); }
};
A.setStep = async () => {
  const opts = [0.5, 1, 1.25, 2, 2.5, 5];
  const v = await actionSheet({ title: t('defaultStep'), options: opts.map((s) => ({ label: fmtNum(s) + ' kg', value: s, checked: s === S.settings.step })) });
  if (v) { S.settings.step = v; persist('settings'); render(); }
};

A.backupExport = async () => {
  const data = JSON.stringify(await exportData());
  const name = `gymbie-backup-${todayStr()}.json`;
  const mark = () => { S.settings.lastBackup = Date.now(); persist('settings'); render(); };
  let file = null;
  try { file = new File([data], name, { type: 'application/json' }); } catch (e) { file = null; }
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); mark(); toast(t('backupDone'), 'check'); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  mark();
  toast(t(isIOS ? 'backupDone' : 'backupSaved'), 'check');
};

CH.backupImport = async (el) => {
  const f = el.files && el.files[0];
  el.value = '';
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch (e) { toast(t('backupInvalid')); return; }
  if (!data || data.app !== 'gymlog') { toast(t('backupInvalid')); return; }
  const n = (data.sessions || []).length;
  const text = t('restoreText', { n, date: data.exportedAt ? fmtDate(data.exportedAt, true) : '?' }) + (cloud.loggedIn() ? '\n\n' + t('restoreAccountNote') : '');
  const ok = await confirmDialog({ title: t('restoreQ'), text, ok: t('restore'), danger: true });
  if (!ok) return;
  await replaceAll(data);
  invalidateEx();
  ensureLibrary();
  toast(t('restored'), 'check');
  go('home', true);
};

A.wipeAll = async () => {
  const text = t('wipeText') + (cloud.loggedIn() ? '\n\n' + t('wipeAccountNote') : '');
  const ok = await confirmDialog({ title: t('wipeQ'), text, ok: t('wipeAll'), danger: true });
  if (!ok) return;
  const ok2 = await confirmDialog({ title: t('wipeQ2'), text: t('wipeText2'), ok: t('wipeAll'), danger: true });
  if (!ok2) return;
  // Eerst loskoppelen van het account, zodat het wissen niet naar de server wordt gesynchroniseerd
  await cloud.forgetAccountLocally();
  await replaceAll({ settings: { lang: S.settings.lang } });
  invalidateEx();
  location.reload();
};

// ---------- Lichaamsgewicht ----------
registerView('bodyweight', () => {
  const bw = [...S.bodyweight].sort((a, b) => b.t - a.t);
  const pts = [...bw].reverse().map((e) => ({ x: e.t, y: e.kg, tip: `<b>${esc(fmtNum(e.kg))} kg</b><span>${esc(fmtDate(e.t, true))}</span>` }));
  return `${navBar({ title: t('bodyweight') })}
    <div class="card bw-add">
      <label class="field"><span>${t('weightKg')}</span><input id="bw-kg" inputmode="decimal" placeholder="${bw[0] ? fmtNum(bw[0].kg) : '80'}" autocomplete="off"></label>
      <label class="field"><span>${t('date')}</span><input id="bw-date" type="date" value="${todayStr()}"></label>
      <button class="btn primary" data-a="bwAdd">${t('add')}</button>
    </div>
    <div class="card"><p class="chart-title">${t('bodyweight')} (kg)</p>${lineChart({ series: [{ name: t('bodyweight'), color: 'var(--accent)', points: pts }], xFmt: (x) => fmtDate(x), yFmt: (v) => fmtNum(v), emptyText: t('bwEmpty') })}</div>
    ${bw.length ? `<div class="list-card">${bw.map((e) => `<div class="list-row"><span class="lr-main">${esc(fmtDate(e.t, true))}</span><b>${fmtNum(e.kg)} kg</b><button class="icon-btn" data-a="bwDel" data-id="${e.id}" aria-label="${t('delete')}">${icon('trash', 'sm')}</button></div>`).join('')}</div>` : ''}`;
}, { tab: 'profile' });

A.bwAdd = () => {
  const kg = parseNum(document.getElementById('bw-kg').value);
  if (!kg || kg < 20 || kg > 400) { toast(t('bwInvalid')); return; }
  const ts = dateStrToTs(document.getElementById('bw-date').value) + 12 * 3600e3;
  S.bodyweight.push({ id: uid(), t: ts, kg });
  persist('bodyweight');
  render();
  toast(t('saved'), 'check');
};
A.bwDel = (el) => {
  S.bodyweight = S.bodyweight.filter((e) => e.id !== el.dataset.id);
  persist('bodyweight');
  render();
};

// ---------- Gyms ----------
registerView('gyms', () => `${navBar({ title: t('gyms'), right: `<button class="icon-btn accent" data-a="gymAdd" aria-label="${t('addGym')}">${icon('plus')}</button>` })}
  <div class="list-card">${S.gyms.map((g) => {
    const n = S.sessions.filter((s) => s.gymId === g.id && !s.imported).length;
    const loc = geoOk() && locOf(g.id);
    return `<div class="list-row"><span class="lr-main">${esc(g.name)}<small>${t('nWorkoutsLogged', { n })}${S.settings.gymId === g.id ? ' · ' + t('current') : ''}${loc ? ' · ' + t('locSet') : ''}</small></span>
      ${geoOk() ? `<button class="icon-btn ${loc ? 'accent' : ''}" data-a="gymLoc" data-id="${g.id}" aria-label="${t('gymLocation')}">${icon('pin', 'sm')}</button>` : ''}
      <button class="icon-btn" data-a="gymEdit" data-id="${g.id}" aria-label="${t('edit')}">${icon('note', 'sm')}</button>
      <button class="icon-btn" data-a="gymDel" data-id="${g.id}" aria-label="${t('delete')}">${icon('trash', 'sm')}</button></div>`;
  }).join('') || `<p class="muted pad">${t('noGyms')}</p>`}</div>
  <p class="hint">${t('gymsHint')}</p>
  ${geoOk() ? `<div class="list-card"><button class="list-row" data-a="gymAutoToggle">${icon('pin')}<span class="lr-main">${t('gymAuto')}<small>${t('gymAutoSub')}</small></span><span class="switch ${autoOn() ? 'on' : ''}"></span></button></div>
  <p class="hint">${t('gymLocHint')}</p>` : ''}`, { tab: 'profile' });

A.gymAdd = async () => {
  const name = await promptText({ title: t('addGym'), placeholder: t('gymNamePh') });
  if (!name) return;
  S.gyms.push({ id: uid(), name });
  if (!S.settings.gymId) S.settings.gymId = S.gyms[0].id;
  persist('gyms', 'settings');
  render();
};
A.gymEdit = async (el) => {
  const g = S.gyms.find((x) => x.id === el.dataset.id);
  const name = await promptText({ title: t('renameGym'), value: g.name });
  if (!name) return;
  g.name = name;
  persist('gyms');
  render();
};
A.gymDel = async (el) => {
  const g = S.gyms.find((x) => x.id === el.dataset.id);
  const used = S.sessions.some((s) => s.gymId === g.id) || S.templates.some((x) => x.gymId === g.id);
  if (used) { toast(t('gymInUse')); return; }
  const ok = await confirmDialog({ title: t('deleteGymQ'), text: g.name, ok: t('delete'), danger: true });
  if (!ok) return;
  S.gyms = S.gyms.filter((x) => x.id !== g.id);
  forgetGym(g.id);
  if (S.settings.gymId === g.id) S.settings.gymId = S.gyms[0] ? S.gyms[0].id : null;
  persist('gyms', 'settings');
  render();
};
