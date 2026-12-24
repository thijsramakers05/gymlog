// Garmin-scherm (Profiel › Instellingen › Garmin, #/garmin), het postvak vanzelf lezen, en de herstel-kaart in Duur.
// 1.21.0: Garmin werkt via een iPhone-opdracht (zie js/garmin.js). Hier maakt de gebruiker de koppeltekst
// (ophaalcode + eigen Garmin-sleutel, alleen in het geheugen) die hij in de opdracht plakt.
import { S } from '../store.js';
import { A, registerView, render, go, route } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, relDay } from '../util.js';
import { navBar } from './shared.js';
import { confirmDialog, toast } from '../ui.js';
import { isIOS } from '../device.js';
import * as cloud from '../cloud.js';
import * as G from '../garmin.js';
import { watchSection, watchPaired } from './watch.js';
import { askRouteShare } from './routes.js';
import { syncRoutes, refreshRoutes, routesOn, routesGot, setRoutesOn, hasRoute } from '../routes.js';

const KEY_URL = 'https://connect.garmin.com/app/settings/personalApiToken';
const SHORTCUT_URL = 'garmin/Gymbie-Garmin.shortcut';
let making = false;
let fetching = false;
let setup = false; // uitleg en koppeltekst tonen terwijl al gekoppeld
let linkText = ''; // ophaalcode + Garmin-sleutel; alleen in het geheugen, nooit bewaard of verstuurd
let shortcutOk = null; // staat het opdracht-bestand online? (null = nog niet gekeken)

// Korte status voor de rij in Instellingen
export function garminSub() {
  if (!G.connected()) return t(watchPaired() ? 'gwPaired' : 'gNotConnected');
  const ld = G.lastDrop();
  return ld ? t('gConnectedLast', { when: relDay(ld) }) : t('gConnectedNone');
}

// ---------- Postvak lezen (ook vanzelf) ----------
function busyWorkout() {
  return !!S.active;
}
export async function runSync({ manual = false, quiet = false } = {}) {
  if (!G.connected() || !cloud.loggedIn()) return;
  if (!manual && busyWorkout()) return;
  const recBefore = JSON.stringify(G.recoveryCached());
  try {
    const added = await G.syncGarmin({ manual });
    const routes = await syncRoutes({ manual }).catch(() => []); // daarna de routes, want die horen bij een training
    if (added && added.length) {
      if (!busyWorkout()) render();
      toast(G.addedText(added), 'check', {
        label: t('undo'),
        fn: async () => { await G.undoAdded(added); toast(t('gUndone')); render(); },
      });
    } else if (added && added.merged && added.merged.length) {
      if (!busyWorkout()) render();
      toast(t(added.merged.length === 1 ? 'gMerged1' : 'gMergedN', { n: added.merged.length }), 'check');
    } else if (routes.length) {
      if (!busyWorkout()) render();
      toast(t(routes.length === 1 ? 'rouAdded1' : 'rouAddedN', { n: routes.length }), 'check');
    } else if (manual && added) {
      toast(G.lastDrop() ? t('gNothingNew') : t('gNothingYet'));
    }
    if (routes.length) setTimeout(askRouteShare, 1200);
    if (!(added && added.length) && !busyWorkout() && JSON.stringify(G.recoveryCached()) !== recBefore) render();
    if (manual && !quiet) render();
  } catch (e) {
    if (manual) toast(G.errText(e), 'warn');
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
export function recoveryCard() {
  if (!G.recoveryOn() || !cloud.loggedIn()) return '';
  const r = G.recoveryCached();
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

// Melding in Duur als de iPhone-opdracht al een tijd niets heeft afgeleverd
function problemBox(asButton) {
  const p = G.dropProblem();
  if (!p) return '';
  const txt = p === 'never'
    ? `<b>${t('gNeverH')}</b> ${t('gNeverText')}`
    : `<b>${esc(t('gStaleH', { when: relDay(G.lastDrop()) }))}</b> ${t('gStaleText')}`;
  return asButton
    ? `<button class="warn-box en-gnote" data-a="go" data-to="garmin">${icon('warn', 'sm')}<span>${txt}</span></button>`
    : `<div class="warn-box">${icon('warn', 'sm')}<span>${txt}</span></div>`;
}
export function garminNotice() {
  return G.connected() ? problemBox(true) : '';
}

// ---------- Scherm ----------
function checkShortcut() {
  if (shortcutOk !== null) return;
  shortcutOk = false;
  fetch(SHORTCUT_URL, { method: 'HEAD', cache: 'no-store' })
    .then((r) => { shortcutOk = r.ok; if (r.ok) render(); })
    .catch(() => { shortcutOk = null; });
}

// Een web-app op het beginscherm van de iPhone kan geen bestanden downloaden: hij toonde het opdrachtbestand
// als tekst (1.21.0), en Safari deed dat ook bij het bestand zelf (1.21.1). Daarom op de iPhone de
// installatiepagina garmin/install.html in Safari openen (x-safari-https://, iOS 17+): die zet het bestand klaar
// als echte download. Op andere toestellen een gewone download.
function installButton() {
  const file = new URL(SHORTCUT_URL, location.href);
  const page = new URL('garmin/install.html?l=' + (S.settings.lang === 'en' ? 'en' : 'nl'), location.href);
  const href = isIOS ? 'x-safari-' + page.href : file.href;
  const show = page.host + page.pathname;
  return `<a class="btn primary btn-block g-btn" href="${esc(href)}" ${isIOS ? '' : 'download="Gymbie-Garmin.shortcut"'}>${icon('download', 'sm')}<span>${t('gInstall')}</span></a>
    ${isIOS ? `<p class="hint">${t('gInstallManual')} <b class="g-url">${esc(show)}</b></p>` : ''}`;
}

function setupSteps() {
  checkShortcut();
  const install = shortcutOk ? installButton() : `<p class="hint">${t('gInstallSoon')}</p>`;
  const made = linkText
    ? `<div class="g-made">${icon('check', 'sm')}<span>${t('gMade')}</span></div>
       <button class="btn primary btn-block g-btn" data-a="gCopy">${icon('copy', 'sm')}<span>${t('gCopy')}</span></button>`
    : `<label class="field"><span>${t('gKeyLabel')}</span><input id="g-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(t('gKeyPh'))}"></label>
       <button class="btn ${G.connected() ? 'secondary' : 'primary'} btn-block" data-a="gMake" ${making ? 'disabled' : ''}>${t(making ? 'gMaking' : 'gMake')}</button>`;
  return `${isIOS ? '' : `<div class="warn-box">${icon('phone', 'sm')}<span>${t('gIphoneOnly')}</span></div>`}
    <h2 class="list-h">${t('gHowH')}</h2>
    <div class="card">
      <ol class="g-steps">
        <li>${t('gStep1')} <a href="${KEY_URL}" target="_blank" rel="noopener">${t('gStep1Link')}</a></li>
        <li>${t('gStep2')}</li>
      </ol>
      ${made}
      <ol class="g-steps" start="3">
        <li>${t('gStep3')}</li>
      </ol>
      ${install}
      <ol class="g-steps" start="4">
        <li>${t('gStep4')}</li>
        <li>${t('gStep5')}</li>
      </ol>
    </div>
    <p class="hint">${t('gPrivacy')}</p>`;
}

// Routes (1.33.0) komen alleen mee met de nieuwe opdracht. Is er nog nooit een binnengekomen, dan uitleggen hoe je
// die installeert. De koppeltekst staat nog in de oude opdracht, dus een nieuwe sleutel is niet nodig.
let rouAsked = 0;
function askRoutesState() {
  if (!G.connected() || !cloud.loggedIn() || Date.now() - rouAsked < 60000) return;
  rouAsked = Date.now();
  refreshRoutes().then((ch) => { if (ch && route.name === 'garmin') render(); }).catch(() => {});
}
function routesUpgrade() {
  if (!isIOS || !routesOn() || routesGot() || !G.lastDrop() || setup || linkText) return '';
  if (!S.sessions.some((s) => s.src === 'garmin' && ['run', 'bike'].includes(s.sport) && s.dist > 0)) return '';
  checkShortcut();
  if (!shortcutOk) return '';
  return `<div class="card rou-up"><b>${t('rouUpH')}</b><p>${t('rouUpText')}</p>
    <ol class="g-steps"><li>${t('rouUp1')}</li><li>${t('rouUp2')}</li><li>${t('rouUp3')}</li></ol>${installButton()}</div>`;
}
A.gToggleRoutes = async () => {
  const p = setRoutesOn(!routesOn()); // zet de nieuwe stand meteen
  render();
  try { await p; } catch (e) { toast(G.errText(e), 'warn'); }
  render();
};

registerView('garmin', () => {
  const head = navBar({ title: 'Garmin', backTo: 'settings' });
  if (!cloud.loggedIn()) {
    return `${head}<div class="card g-intro">${icon('watch', 'lg')}<p>${t('gIntro')}</p><p class="muted small">${t('gNeedLogin')}</p>
      <button class="btn primary btn-block" data-a="go" data-to="account">${t('accountLogin')}</button></div>`;
  }
  if (!G.connected()) {
    return `${head}${watchSection()}<div class="card g-intro">${icon('watch', 'lg')}<p>${t('gIntro')}</p></div>${setupSteps()}`;
  }
  const ld = G.lastDrop();
  const bad = !!G.dropProblem();
  const n = S.sessions.filter((x) => x.src === 'garmin').length;
  return `${head}
    ${problemBox(false)}
    <div class="card g-status">
      <div class="g-st-top"><span class="g-dot ${bad ? 'bad' : 'ok'}"></span><b>${t('gConnected')}</b></div>
      <p class="muted small">${esc([ld ? t('gLastDrop', { when: relDay(ld) }) : t('gNoDrop'), t('gInGymbie', { n })].join(' · '))}</p>
      <button class="btn secondary btn-block" data-a="gFetch" ${fetching ? 'disabled' : ''}>${icon('refresh', 'sm')}<span>${t(fetching ? 'gFetching' : 'gFetchNow')}</span></button>
    </div>
    <div class="list-card">
      <button class="list-row" data-a="gToggleAll">${icon('list')}<span class="lr-main">${t('gAll')}<small>${t(G.importAll() ? 'gAllOnSub' : 'gAllOffSub')}</small></span><span class="switch ${G.importAll() ? 'on' : ''}"></span></button>
      <button class="list-row" data-a="gToggleRec">${icon('heart')}<span class="lr-main">${t('gRecSetting')}<small>${t('gRecSettingSub')}</small></span><span class="switch ${G.recoveryOn() ? 'on' : ''}"></span></button>
      <button class="list-row" data-a="gToggleRoutes" aria-pressed="${routesOn()}">${icon('route')}<span class="lr-main">${t('rouSetting')}<small>${t(routesOn() ? 'rouSettingOn' : 'rouSettingOff')}</small></span><span class="switch ${routesOn() ? 'on' : ''}"></span></button>
      ${S.sessions.some(hasRoute) ? `<button class="list-row" data-a="go" data-to="routes">${icon('list')}<span class="lr-main">${t('enRoutes')}<small>${t('rouListSub')}</small></span>${icon('chevR', 'sm muted')}</button>` : ''}
    </div>
    ${routesUpgrade()}
    <p class="hint">${t('gHowWorks')}</p>
    ${setup || linkText ? setupSteps() : `<div class="list-card"><button class="list-row" data-a="gSetup">${icon('phone')}<span class="lr-main">${t('gSetupAgain')}<small>${t('gSetupAgainSub')}</small></span></button></div>`}
    <div class="list-card"><button class="list-row danger" data-a="gDisconnect">${icon('trash')}<span class="lr-main">${t('gDisconnect')}</span></button></div>
    ${watchSection()}`;
}, { tab: 'profile', after: askRoutesState });

A.gSetup = () => { setup = true; render(); };
A.gMake = async (el) => {
  const inp = document.getElementById('g-key');
  // Plakt iemand een oude koppeltekst in plaats van alleen de sleutel, dan de oude ophaalcode eruit halen
  // (anders stuurt de opdracht twee codes mee en weigert Gymbie de trainingen bij stap 4/4).
  const key = inp ? inp.value.replace(/GYM-[0-9A-Fa-f]{24}/gi, '').replace(/\s+/g, '') : '';
  if (key.length < 20) { toast(t(key ? 'gKeyShort' : 'gKeyEmpty'), 'warn'); return; }
  if (making) return;
  if (G.connected()) {
    const ok = await confirmDialog({ title: t('gNewQ'), text: t('gNewText'), ok: t('gMake') });
    if (!ok) return;
  }
  making = true;
  el.disabled = true;
  el.textContent = t('gMaking');
  try {
    const code = await G.newCode();
    linkText = code + ' ' + key;
  } catch (e) {
    toast(G.errText(e), 'warn');
  }
  making = false;
  render();
};
A.gCopy = async () => {
  if (!linkText) return;
  try {
    await navigator.clipboard.writeText(linkText);
    toast(t('gCopied'), 'check');
  } catch (e) {
    // Klembord geweigerd: tekst in een veld zetten en selecteren, dan kan de gebruiker zelf kopiëren
    const ta = document.createElement('textarea');
    ta.value = linkText;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
    ta.remove();
    toast(t(ok ? 'gCopied' : 'gCopyFail'), ok ? 'check' : 'warn');
  }
};
A.gFetch = async () => {
  if (fetching) return;
  fetching = true;
  render();
  try {
    await runSync({ manual: true, quiet: true });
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
  try {
    await G.disconnect();
  } catch (e) {
    toast(G.errText(e), 'warn');
    return;
  }
  linkText = '';
  setup = false;
  toast(t('gDisconnected'));
  render();
};
// Vanuit Duur
A.gSyncNow = () => runSync({ manual: true });
A.gOpen = () => go('garmin');
