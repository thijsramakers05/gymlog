// Installeren als app (1.14.1): uitleg per toestel en op Android een echte knop "Installeren".
// Chrome geeft met 'beforeinstallprompt' aan dat installeren kan. We bewaren dat moment en laten het venster
// van Chrome pas zien als je zelf op Installeren tikt. De iPhone kent dit niet: daar blijft het de uitleg.
import { A, route, setNotice } from './core.js';
import { t } from './i18n.js';
import { icon } from './util.js';
import { openSheet, closeSheet, toast } from './ui.js';
import { isIOS, isAndroid, standalone } from './device.js';
import { onOldHost } from './move.js';

const HIDE = 'gymbie-install-hidden';
let offer = null; // bewaarde installatievraag van Chrome

const hidden = () => { try { return localStorage.getItem(HIDE) === '1'; } catch (e) { return false; } };
const hide = () => { try { localStorage.setItem(HIDE, '1'); } catch (e) { /* privémodus */ } };
const dropBanner = () => { const b = document.querySelector('.install-banner'); if (b) b.remove(); };

// Al geïnstalleerd en geopend als app: op Android is de uitleg dan niet meer nodig
export const showInstallRow = () => isIOS || !standalone();

// Kaartje boven de trainingen: alleen op Android, in de browser, en alleen als Chrome het aanbiedt
function installNotice() {
  if (!offer || !isAndroid || standalone() || hidden() || route.name !== 'home') return '';
  return `<div class="move-banner install-banner">${icon('download')}<div class="mb-body"><b>${t('insBannerTitle')}</b>
    <p>${t('insBannerText')}</p>
    <div class="mb-btns"><button class="btn small primary" data-a="installNow">${t('insNow')}</button><button class="btn small secondary" data-a="installHide">${t('insLater')}</button></div></div></div>`;
}

// other = kaartje dat mag verschijnen als er niets te installeren valt (feedback.js)
export function initInstall(other) {
  if (!onOldHost()) setNotice(() => installNotice() || other()); // op de oude link staat daar de verhuismelding
}

window.addEventListener('beforeinstallprompt', (e) => {
  if (onOldHost()) return; // installeren doe je op de nieuwe link
  e.preventDefault();
  offer = e;
  // Kaartje erbij zetten zonder het scherm opnieuw op te bouwen (je kunt net iets aan het typen zijn)
  const main = document.querySelector('#app > main');
  const html = installNotice();
  if (!main || !html || document.querySelector('.install-banner')) return;
  main.querySelectorAll('.move-banner').forEach((x) => x.remove()); // nooit twee kaartjes tegelijk
  main.insertAdjacentHTML('afterbegin', html);
});
window.addEventListener('appinstalled', () => {
  offer = null;
  dropBanner();
  toast(t('insDone'), 'check');
});

A.installNow = async (el) => {
  const p = offer;
  if (!p) { A.installHelp(); return; }
  offer = null; // Chrome staat dit per aanbod één keer toe
  const inSheet = !!el.closest('.sheet-wrap');
  try {
    await p.prompt();
    const c = await p.userChoice;
    dropBanner();
    if (inSheet) closeSheet();
    if (c && c.outcome !== 'accepted') hide(); // niet blijven vragen; het kan altijd nog via Profiel
  } catch (e) {
    dropBanner();
    if (!inSheet) A.installHelp();
    toast(t('insFailed'));
  }
};
A.installHide = () => { hide(); dropBanner(); };

const steps = (keys) => `<ol class="steps">${keys.map((k) => `<li>${t(k)}</li>`).join('')}</ol>`;
const IOS = ['install1', 'install2', 'install3', 'install4'];
const ANDROID = ['insA1', 'insA2', 'insA3', 'install4'];

A.installHelp = () => {
  let body;
  if (isIOS) body = `${steps(IOS)}<p class="hint">${t('installNote')}</p>`;
  else {
    const btn = offer ? `<button class="btn primary btn-block" data-a="installNow">${icon('download', 'sm')} ${t('insNow')}</button>` : '';
    if (isAndroid) body = `${btn}${btn ? `<p class="hint">${t('insManual')}</p>` : ''}${steps(ANDROID)}<p class="hint">${t('insANote')}</p>`;
    else body = `${btn}<h4 class="ins-h">iPhone</h4>${steps(IOS)}<h4 class="ins-h">Android</h4>${steps(ANDROID)}`;
  }
  const main = !isIOS && offer ? 'secondary' : 'primary';
  openSheet(`<h3 class="sheet-title">${t('installHelp')}</h3>${body}
    <button class="btn ${main} btn-block" data-a="closeSheet">${t('ok')}</button>`, { cls: 'form-sheet' });
};
