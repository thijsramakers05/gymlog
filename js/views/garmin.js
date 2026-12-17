// Garmin-scherm (Profiel › Instellingen › Garmin, #/garmin), automatisch ophalen, en de herstel-kaart in Duur.
import { S } from '../store.js';
import { A, registerView, render, go } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, relDay, fmtDate } from '../util.js';
import { navBar } from './shared.js';
import { confirmDialog, toast } from '../ui.js';
import * as cloud from '../cloud.js';
import * as G from '../garmin.js';

const KEY_URL = 'https://connect.garmin.com/app/settings/personalApiToken';
const DAYS = [30, 90, 180, 365];
let keyDays = 365;
let connecting = false;
let fetching = false;

// Korte status voor de rij in Instellingen
export function garminSub() {
  if (!G.connected()) return t('gNotConnected');
  const s = G.gState();
  if (s.keyBad) return t('gKeyBadShort');
  return s.since ? t('gConnectedLast', { when: relDay(s.since) }) : t('gConnected');
}

// ---------- Ophalen (ook vanzelf) ----------
function busyWorkout() {
  return !!S.active;
}
export async function runSync({ manual = false, quiet = false } = {}) {
  if (!G.connected() || !cloud.loggedIn()) return;
  if (!manual && busyWorkout()) return;
  try {
    const added = await G.syncGarmin({ manual });
    if (added && added.length) {
      if (!busyWorkout()) render();
      toast(G.addedText(added), 'check', {
        label: t('undo'),
        fn: async () => { await G.undoAdded(added); toast(t('gUndone')); render(); },
      });
    } else if (manual && added) {
      toast(t('gNothingNew'));
    }
    if (manual && !quiet) render();
  } catch (e) {
    if (manual) toast(e && e.code === 'key' ? t('gKeyBad') : G.errText(e), 'warn');
    if (e && e.code === 'key') render();
  }
}

// Vanzelf: bij openen en terugkomen in de app
export function initGarmin() {
  setTimeout(() => runSync(), 4000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') setTimeout(() => runSync(), 1500);
  });
}

// ---------- Herstel-kaart (Duur › Volgende) ----------
let recAsked = 0;
export function recoveryCard() {
  if (!G.recoveryOn() || !cloud.loggedIn()) return '';
  const r = G.recoveryCached();
  if (Date.now() - recAsked > 60000) {
    recAsked = Date.now();
    const before = JSON.stringify(r);
    G.loadRecovery().then((n) => { if (n && JSON.stringify(n) !== before) render(); }).catch(() => {});
  }
  const v = G.recoveryVerdict(r);
  if (!v) return '';
  const bits = [];
  if (r.hrv) bits.push(t('gRecHrv', { n: r.hrv }));
  if (r.rhr) bits.push(t('gRecRhr', { n: r.rhr }));
  return `<div class="card en-rec ${v.k}">
    <div class="en-rec-top">${icon(v.k === 'ok' ? 'check' : 'warn', 'sm')}<b>${t(v.k === 'ok' ? 'gRecOk' : 'gRecWarn')}</b></div>
    ${v.why.length ? `<p>${esc(v.why.join(' · '))}</p><p class="en-why">${t('gRecAdvice')}</p>` : `<p class="en-why">${esc(bits.join(' · '))}</p>`}
  </div>`;
}

// Melding in Duur als de sleutel niet meer werkt of bijna verloopt
export function garminNotice() {
  if (!G.connected()) return '';
  const s = G.gState();
  if (s.keyBad) return `<button class="warn-box en-gnote" data-a="go" data-to="garmin">${icon('warn', 'sm')}<span><b>${t('gKeyBad')}</b> ${t('gKeyBadText')}</span></button>`;
  if (G.keyExpiresSoon()) return `<button class="warn-box en-gnote" data-a="go" data-to="garmin">${icon('clock', 'sm')}<span><b>${esc(t('gKeySoon', { date: fmtDate(s.keyExp) }))}</b> ${t('gKeySoonText')}</span></button>`;
  return '';
}

// ---------- Scherm ----------
registerView('garmin', () => {
  const head = navBar({ title: 'Garmin', backTo: 'settings' });
  if (!cloud.loggedIn()) {
    return `${head}<div class="card g-intro">${icon('watch', 'lg')}<p>${t('gIntro')}</p><p class="muted small">${t('gNeedLogin')}</p>
      <button class="btn primary btn-block" data-a="go" data-to="account">${t('accountLogin')}</button></div>`;
  }
  if (!G.connected()) {
    return `${head}
      <div class="card g-intro">${icon('watch', 'lg')}<p>${t('gIntro')}</p></div>
      <h2 class="list-h">${t('gHowH')}</h2>
      <div class="card">
        <ol class="g-steps">
          <li>${t('gStep1')} <a href="${KEY_URL}" target="_blank" rel="noopener">${t('gStep1Link')}</a></li>
          <li>${t('gStep2')}</li>
          <li>${t('gStep3')}</li>
        </ol>
        <label class="field"><span>${t('gKeyLabel')}</span><input id="g-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(t('gKeyPh'))}"></label>
        <span class="field-l">${t('gValidFor')}</span>
        <div class="seg small g-days">${DAYS.map((d) => `<button class="${keyDays === d ? 'on' : ''}" data-a="gDays" data-d="${d}">${t(d === 365 ? 'gYear' : 'gDaysN', { n: d })}</button>`).join('')}</div>
        <p class="hint">${t('gValidHint')}</p>
        <button class="btn primary btn-block" data-a="gConnect" ${connecting ? 'disabled' : ''}>${connecting ? t('gConnecting') : t('gConnect')}</button>
      </div>
      <p class="hint">${t('gPrivacy')}</p>`;
  }
  const s = G.gState();
  const status = s.keyBad
    ? `<div class="warn-box">${icon('warn', 'sm')}<span><b>${t('gKeyBad')}</b> ${t('gKeyBadText')}</span></div>`
    : G.keyExpiresSoon()
      ? `<div class="warn-box">${icon('clock', 'sm')}<span><b>${esc(t('gKeySoon', { date: fmtDate(s.keyExp) }))}</b> ${t('gKeySoonText')}</span></div>`
      : '';
  const n = S.sessions.filter((x) => x.src === 'garmin').length;
  return `${head}
    ${status}
    <div class="card g-status">
      <div class="g-st-top"><span class="g-dot ${s.keyBad ? 'bad' : 'ok'}"></span><b>${t(s.keyBad ? 'gKeyBadShort' : 'gConnected')}</b></div>
      <p class="muted small">${esc([s.since ? t('gLastFetch', { when: relDay(s.since) }) : t('gNeverFetched'), t('gInGymbie', { n }), s.keyExp ? t('gKeyUntil', { date: fmtDate(s.keyExp) }) : ''].filter(Boolean).join(' · '))}</p>
      <button class="btn secondary btn-block" data-a="gFetch" ${fetching ? 'disabled' : ''}>${icon('download', 'sm')}<span>${t(fetching ? 'gFetching' : 'gFetchNow')}</span></button>
    </div>
    <div class="list-card">
      <button class="list-row" data-a="gToggleAll">${icon('list')}<span class="lr-main">${t('gAll')}<small>${t(G.importAll() ? 'gAllOnSub' : 'gAllOffSub')}</small></span><span class="switch ${G.importAll() ? 'on' : ''}"></span></button>
      <button class="list-row" data-a="gToggleRec">${icon('heart')}<span class="lr-main">${t('gRecSetting')}<small>${t('gRecSettingSub')}</small></span><span class="switch ${G.recoveryOn() ? 'on' : ''}"></span></button>
    </div>
    <p class="hint">${t('gHowWorks')}</p>
    ${s.keyBad ? `<h2 class="list-h">${t('gNewKeyH')}</h2><div class="card"><label class="field"><span>${t('gKeyLabel')}</span><input id="g-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(t('gKeyPh'))}"></label>
      <div class="seg small g-days">${DAYS.map((d) => `<button class="${keyDays === d ? 'on' : ''}" data-a="gDays" data-d="${d}">${t(d === 365 ? 'gYear' : 'gDaysN', { n: d })}</button>`).join('')}</div>
      <button class="btn primary btn-block" data-a="gConnect" ${connecting ? 'disabled' : ''}>${connecting ? t('gConnecting') : t('gConnect')}</button>
      <p class="hint"><a href="${KEY_URL}" target="_blank" rel="noopener">${t('gStep1Link')}</a></p></div>` : ''}
    <div class="list-card"><button class="list-row danger" data-a="gDisconnect">${icon('trash')}<span class="lr-main">${t('gDisconnect')}</span></button></div>
    <p class="hint">${t('gPrivacy')}</p>`;
}, { tab: 'profile' });

A.gDays = (el) => {
  keyDays = +el.dataset.d || 365;
  const box = el.closest('.g-days');
  if (box) box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
};
A.gConnect = async (el) => {
  const inp = document.getElementById('g-key');
  const key = inp ? inp.value.trim() : '';
  if (!key) { toast(t('gKeyEmpty'), 'warn'); return; }
  if (connecting) return;
  // Niet opnieuw tekenen tijdens het koppelen: dan blijft de sleutel in het veld staan als het misgaat
  connecting = true;
  el.disabled = true;
  el.textContent = t('gConnecting');
  try {
    await G.connect(key, keyDays);
  } catch (e) {
    connecting = false;
    el.disabled = false;
    el.textContent = t('gConnect');
    toast(G.errText(e), 'warn');
    return;
  }
  connecting = false;
  fetching = true;
  render();
  toast(t('gConnectedToast'), 'check');
  try {
    await runSync({ manual: true, quiet: true });
  } finally {
    fetching = false;
    render();
  }
};
A.gFetch = async () => {
  if (fetching) return;
  fetching = true;
  render();
  try {
    await runSync({ manual: true, quiet: true });
    G.loadRecovery({ force: true }).catch(() => {});
  } finally {
    fetching = false;
    render();
  }
};
A.gToggleAll = () => { G.gSet({ all: !G.importAll() }); render(); };
A.gToggleRec = () => { G.gSet({ recovery: !G.recoveryOn() }); render(); };
A.gDisconnect = async () => {
  const ok = await confirmDialog({ title: t('gDisconnectQ'), text: t('gDisconnectText'), ok: t('gDisconnect'), danger: true });
  if (!ok) return;
  G.disconnect();
  toast(t('gDisconnected'));
  render();
};
// Vanuit Duur
A.gSyncNow = () => runSync({ manual: true });
A.gOpen = () => go('garmin');
