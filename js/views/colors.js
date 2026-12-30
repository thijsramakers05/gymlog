// Kleuren (1.14.0): weergave (automatisch/licht/donker) en kleurenpalet, en sinds 1.36.0 de stijl (glas of klassiek).
// Geldt meteen; synct via je account.
import { A, registerView, render } from '../core.js';
import { t } from '../i18n.js';
import { icon } from '../util.js';
import { navBar } from './shared.js';
import { PALETTES, MODES, STYLES, glassOK, theme, isDark, setTheme } from '../theme.js';

const MODE_KEY = { auto: 'thAuto', light: 'thLight', dark: 'thDark' };
const STYLE_KEY = { glass: 'thGlass', classic: 'thClassic' };
export const palName = (id) => t('thPal_' + id);
export const themeSummary = () => { const th = theme(); return `${palName(th.pal)} · ${t(MODE_KEY[th.mode])}${glassOK ? ` · ${t(STYLE_KEY[th.style])}` : ''}`; };

function tileHTML(p, on, dark) {
  const [bg, card, accent] = dark ? p.d : p.l;
  return `<button class="th-tile ${on ? 'on' : ''}" data-a="thPal" data-p="${p.id}" aria-pressed="${on}">
    <span class="th-sw" style="background:${bg}"><i style="background:${card}"></i><i style="background:${card}"></i><b style="background:${accent}"></b></span>
    <span class="th-name">${palName(p.id)}${on ? icon('check') : ''}</span></button>`;
}

registerView('colors', () => {
  const th = theme();
  const dark = isDark(th);
  return `${navBar({ title: t('thColors'), backTo: 'settings' })}
    ${glassOK ? `<h2 class="list-h">${t('thStyle')}</h2>
    <div class="seg th-seg">${STYLES.map((s) => `<button class="${th.style === s ? 'on' : ''}" data-a="thStyle" data-s="${s}" aria-pressed="${th.style === s}">${t(STYLE_KEY[s])}</button>`).join('')}</div>
    <p class="hint">${t('thStyleHint')}</p>` : ''}
    <h2 class="list-h">${t('thMode')}</h2>
    <div class="seg th-seg">${MODES.map((m) => `<button class="${th.mode === m ? 'on' : ''}" data-a="thMode" data-m="${m}">${t(MODE_KEY[m])}</button>`).join('')}</div>
    <h2 class="list-h">${t('thPalette')}</h2>
    <div class="th-grid">${PALETTES.map((p) => tileHTML(p, th.pal === p.id, dark)).join('')}</div>
    <p class="hint">${t('thHint')}</p>`;
}, { tab: 'profile' });

A.thStyle = (el) => { setTheme({ style: el.dataset.s }); render(); };
A.thMode =(el) => { setTheme({ mode: el.dataset.m }); render(); };
A.thPal = (el) => { setTheme({ pal: el.dataset.p }); render(); };
