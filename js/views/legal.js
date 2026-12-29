// Privacy en huisregels in de app (1.34.0). De tekst staat maar op één plek: privacy.html, die ook los van de app
// werkt (voor de Garmin-winkel). Hier lezen we daar het Nederlandse of Engelse blok uit.
import { S } from '../store.js';
import { A, registerView, render, route } from '../core.js';
import { t } from '../i18n.js';
import { icon } from '../util.js';
import { openSheet } from '../ui.js';
import { navBar } from './shared.js';

let page = null; // het gelezen document
let failed = false;

async function load() {
  if (page) return page;
  failed = false;
  const res = await fetch(new URL('../../privacy.html', import.meta.url).href);
  if (!res.ok) throw new Error('privacy ' + res.status);
  page = new DOMParser().parseFromString(await res.text(), 'text/html');
  return page;
}
const part = (sel) => {
  const el = page && page.querySelector(`article[lang="${S.settings.lang === 'en' ? 'en' : 'nl'}"]${sel || ''}`);
  return el ? el.innerHTML : '';
};

registerView('privacy', () => {
  const head = navBar({ title: t('legalTitle'), backTo: 'account' });
  if (!page && !failed) {
    load().catch(() => { failed = true; }).then(() => { if (route.name === 'privacy') render(); });
  }
  if (failed) {
    failed = false; // de volgende keer opnieuw proberen
    return `${head}<p class="muted center pad">${t('errOffline')}</p>`;
  }
  return `${head}<div class="legal">${page ? part() : `<p class="muted center pad">${t('loading')}</p>`}</div>`;
}, { tab: 'profile' });

// Korte huisregels als vel, zodat een half getypte reactie gewoon blijft staan
A.rulesShow = async () => {
  try { await load(); } catch (e) { /* geen internet: dan alleen de korte zin */ }
  const list = part(' [data-rules]');
  openSheet(`<div class="as-title">${t('rulesTitle')}<small>${t('rulesSub')}</small></div>
    <div class="legal rules">${list ? `<ul>${list}</ul>` : ''}<p>${t('rulesReport')}</p></div>
    <button class="as-cancel" data-a="closeSheet">${t('close')}</button>`, { cls: 'as' });
};

export const legalRow = () => `<button class="list-row" data-a="go" data-to="privacy">${icon('lock')}<span class="lr-main">${t('legalTitle')}<small>${t('legalSub')}</small></span>${icon('chevR', 'sm muted')}</button>`;
