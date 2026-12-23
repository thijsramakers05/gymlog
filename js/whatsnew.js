// Na een update één keer laten zien wat er nieuw is, plus het balkje "Nieuwe versie klaar · Vernieuwen".
// De laatst geziene versie staat per toestel in localStorage (niet gesynct: elk toestel krijgt de update apart).
import { S } from './store.js';
import { t } from './i18n.js';
import { esc, icon, fmtDate, dateStrToTs } from './util.js';
import { A, registerView, route, go } from './core.js';
import { openSheet, closeSheet } from './ui.js';
import { navBar } from './views/shared.js';
import { VERSION, CHANGES, cmpVer } from './changelog.js';
import { isAndroid } from './device.js';
import { watchOn } from './live.js';

const KEY = 'gymbie-seen-version';
const FIRST_WITH_NOTES = '1.10.0'; // eerdere versies kenden deze melding nog niet

const txt = (pair) => pair[S.settings.lang === 'en' ? 1 : 0];
const getSeen = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
const setSeen = (v) => { try { localStorage.setItem(KEY, v); } catch (e) { /* privémodus */ } };

function versionHTML(c, head) {
  return `<div class="wn-ver">${head ? `<h4>${t('wnVersion', { v: c.v })}${c.date ? `<span>${esc(fmtDate(dateStrToTs(c.date)))}</span>` : ''}</h4>` : ''}
    <ul class="wn-list">${c.items.map((it) => `<li>${esc(txt(it))}</li>`).join('')}</ul></div>`;
}

// Bij het opstarten: is dit een nieuwere versie dan de vorige keer op dit toestel?
export function checkWhatsNew() {
  let seen = getSeen();
  if (!seen) {
    // Nieuwe gebruiker: niets gemist. Bestaande gebruiker van vóór deze melding: laat de nieuwste versie zien.
    const used = S.sessions.length || S.templates.length || S.bodyweight.length || S.foods.length || Object.keys(S.foodDays).length;
    if (!used) { setSeen(VERSION); return; }
    seen = CHANGES.find((c) => cmpVer(c.v, FIRST_WITH_NOTES) < 0)?.v || '0';
  }
  if (cmpVer(seen, VERSION) >= 0) return;
  // Niet tijdens een workout of bij inloggen via een e-maillink; dan de volgende keer
  if (S.active || route.name === 'workout' || route.name === 'account') return;
  // Updates die alleen Android of het horloge raken: elders geen melding
  const forMe = (c) => (c.only === 'android' ? isAndroid : c.only === 'watch' ? watchOn() : true);
  const news = CHANGES.filter((c) => cmpVer(c.v, seen) > 0 && cmpVer(c.v, VERSION) <= 0 && forMe(c)).slice(0, 3);
  if (!news.length) { setSeen(VERSION); return; }
  setTimeout(() => {
    if (document.querySelector('.sheet-wrap, .dlg-wrap')) return;
    const one = news.length === 1;
    const cta = news[0].go && /^[a-z]+$/.test(news[0].go.to) ? news[0].go : null; // nieuwste versie kan naar een scherm wijzen
    openSheet(`<div class="wn-head"><span class="wn-ic">${icon('star')}</span><h3>${one ? t('wnTitle', { v: news[0].v }) : t('wnTitleMulti')}</h3></div>
      ${news.map((c) => versionHTML(c, !one)).join('')}
      ${cta ? `<button class="btn primary btn-block" data-a="wnGo" data-to="${cta.to}">${esc(txt(cta.label))}</button>
      <button class="btn secondary btn-block" data-a="closeSheet">${t('wnOk')}</button>` : `<button class="btn primary btn-block" data-a="closeSheet">${t('wnOk')}</button>`}
      <button class="link small wn-all" data-a="wnAll">${t('wnAll')}</button>`, { cls: 'wn', onClose: () => setSeen(VERSION) });
  }, 700);
}
A.wnAll = () => { closeSheet(); go('whatsnew'); };
A.wnGo = (el) => { closeSheet(); go(el.dataset.to); };

// Alle updates, onder Profiel
registerView('whatsnew', () => `${navBar({ title: t('whatsNew'), backTo: 'profile' })}
  ${CHANGES.map((c) => `<div class="card">${versionHTML(c, true)}</div>`).join('')}
  <p class="muted center small pad">Gymbie ${VERSION}</p>`, { tab: 'profile' });

// ---------- Nieuwe versie klaar ----------
// De service worker neemt een nieuwe versie meteen over, maar deze pagina draait nog de oude code.
// Dan een balkje: tik op Vernieuwen om hem direct te gebruiken. Nooit vanzelf herladen.
function showUpdateBar() {
  if (document.querySelector('.upd-bar')) return;
  const bar = document.createElement('div');
  bar.className = 'upd-bar';
  bar.innerHTML = `${icon('refresh')}<span>${t('updReady')}</span><button class="upd-go" data-a="updReload">${t('updReload')}</button><button class="upd-x" data-a="updClose" aria-label="${t('close')}">${icon('x')}</button>`;
  document.body.appendChild(bar);
}
A.updReload = () => location.reload();
A.updClose = () => { const b = document.querySelector('.upd-bar'); if (b) b.remove(); };
export const _showUpdateBar = showUpdateBar; // voor testen

export function watchUpdates(reg) {
  const sw = navigator.serviceWorker;
  if (!sw || !reg) return;
  const hadController = !!sw.controller; // bij de allereerste installatie is er niets te vernieuwen
  sw.addEventListener('controllerchange', () => { if (hadController) showUpdateBar(); });
  // De app blijft op de iPhone lang in het geheugen: bij terugkomen af en toe naar een update kijken
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < 20 * 60 * 1000) return;
    last = Date.now();
    reg.update().catch(() => {});
  });
}
