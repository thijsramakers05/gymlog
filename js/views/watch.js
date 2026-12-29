// Horloge koppelen (onderdeel van het Garmin-scherm) en workouts van het horloge vanzelf binnenhalen (1.29.0).
// Sinds 1.34.0 voor iedereen, met toestemming (supabase/store.sql).
import { S } from '../store.js';
import { A, IN, CH, render, go, route } from '../core.js';
import { t } from '../i18n.js';
import { esc, icon, relDay } from '../util.js';
import { choose, confirmDialog, toast } from '../ui.js';
import { prCount } from '../logic.js';
import * as cloud from '../cloud.js';
import * as W from '../watch.js';
import { errText } from '../garmin.js';
import { liveLag } from '../live.js';

let code = '';       // wat er in het codeveld staat (blijft staan als het scherm ververst)
let consent = false; // toestemming aangevinkt
let busy = false;
let checked = 0;     // laatste keer dat de stand is opgevraagd
let askAfter = 0;    // tot dan niet opnieuw vragen welke van twee workouts je wilt houden

export const watchPaired = () => W.watchOn();
const sets = (n) => (n === 1 ? t('gwSet1') : t('nSets', { n }));

// Twee keer gelogd (telefoon en horloge) met andere sets: zelf laten kiezen
async function ask({ name, phone, watch }) {
  if (Date.now() < askAfter) return null; // net op Later getikt
  if (document.querySelector('.sheet-wrap, .dlg-wrap')) return null; // er staat al iets open: de volgende keer vragen
  const pick = await choose({
    title: t('gwTwiceQ'),
    text: t('gwTwiceText', { name, phone: sets(phone), watch: sets(watch) }),
    options: [
      { label: t('gwKeepWatch', { n: sets(watch) }), value: 'watch', primary: true },
      { label: t('gwKeepPhone', { n: sets(phone) }), value: 'phone' },
      { label: t('gwKeepBoth'), value: 'both' },
      { label: t('later'), value: null },
    ],
  });
  if (!pick) askAfter = Date.now() + 3600000;
  return pick;
}

export async function runWatch({ manual = false, now = false } = {}) {
  if (S.active && !manual) return []; // niet tijdens een workout op de telefoon
  if (manual) askAfter = 0;
  try {
    const got = await W.syncWatch(ask, { manual, now });
    if (got.length) {
      if (route.name !== 'workout') render();
      const x = got[got.length - 1];
      const pr = prCount(x.session);
      const msg = got.length > 1 ? t('gwGotN', { n: got.length })
        : x.late ? (x.sets ? t('lvLateSets', { n: sets(x.sets) }) : t('lvLateHr'))
          : x.merged ? t('gwMerged', { name: x.session.name })
            : t('gwGot', { name: x.session.name, n: sets(x.sets) }) + (pr ? ' · ' + t(pr === 1 ? 'gwPr1' : 'gwPrN', { n: pr }) : '');
      toast(msg, 'check', { label: t('gwShow'), fn: () => go('session/' + x.session.id) });
    } else if (manual) toast(t('gwUpToDate'), 'check');
    return got;
  } catch (e) {
    if (manual) toast(errText(e), 'warn');
    else console.warn('horloge', e);
  }
  return [];
}

// Na elke synchronisatie (openen, terugkomen in de app en na een wijziging): dan zijn de gegevens actueel
export function initWatch() {
  cloud.onSynced(() => runWatch());
}

// ---------- Scherm ----------
async function check() {
  if (Date.now() - checked < 15000) return;
  checked = Date.now();
  const before = JSON.stringify([W.wState().seen, W.watchOn()]);
  try {
    await W.status();
  } catch (e) { return; } // geen internet, of de database kent het horloge nog niet
  if (route.name === 'garmin' && JSON.stringify([W.wState().seen, W.watchOn()]) !== before) render();
}

export function watchSection() {
  if (!cloud.loggedIn()) {
    return `<h2 class="list-h">${t('gwH')}</h2>
      <div class="card g-intro"><p>${t('gwLogin')}</p>
        <button class="btn primary btn-block" data-a="go" data-to="account">${t('accountLogin')}</button></div>`;
  }
  check();
  const s = W.wState();
  if (!W.watchOn()) {
    return `<h2 class="list-h">${t('gwH')}</h2>
      <div class="card">
        <p class="gw-p">${t('gwHow')}</p>
        <label class="field"><span>${t('gwCode')}</span><input class="gw-code" data-in="wCode" inputmode="numeric" pattern="[0-9]*" maxlength="7" autocomplete="off" placeholder="000 000" value="${esc(code)}"></label>
        <label class="toggle-row gw-ok"><span>${t('gwOk')}</span><input type="checkbox" data-ch="wOk" ${consent ? 'checked' : ''}></label>
        <button class="link gw-more" data-a="go" data-to="privacy">${t('gwOkMore')}</button>
        <button class="btn primary btn-block" data-a="wPair" ${busy ? 'disabled' : ''}>${t(busy ? 'gMaking' : 'gwPair')}</button>
      </div>`;
  }
  const bits = [s.seen ? t('gwSeen', { when: relDay(s.seen) }) : t('gwNotSeen'), ...(s.count ? [t(s.count === 1 ? 'gwReady1' : 'gwReadyN', { n: s.count })] : [])];
  return `<h2 class="list-h">${t('gwH')}</h2>
    <div class="card g-status">
      <div class="g-st-top"><span class="g-dot ok"></span><b>${t('gwPaired')}</b></div>
      <p class="muted small">${esc(bits.join(' · '))}</p>
      <button class="btn secondary btn-block" data-a="wSyncNow" ${busy ? 'disabled' : ''}>${icon('refresh', 'sm')}<span>${t(busy ? 'gFetching' : 'gwSyncNow')}</span></button>
    </div>
    <p class="hint">${t('gwHint')}</p>
    <p class="hint">${t('lvHint')}${liveLag() ? ' ' + t('lvLag', { s: (liveLag() / 1000).toFixed(1).replace('.', S.settings.lang === 'en' ? '.' : ',') }) : ''}</p>
    <div class="list-card"><button class="list-row danger" data-a="wUnpair">${icon('trash')}<span class="lr-main">${t('gwUnpair')}</span></button></div>`;
}

IN.wCode = (el) => { code = el.value; };
CH.wOk = (el) => { consent = el.checked; };

A.wPair = async () => {
  if (busy) return;
  const digits = code.replace(/\D/g, '');
  if (digits.length !== 6) { toast(t('gwCodeShort'), 'warn'); return; }
  if (!consent) { toast(t('gwOkFirst'), 'warn'); return; }
  busy = true;
  render();
  let msg = ['gwErr', 'warn'];
  try {
    const st = await W.pair(digits, consent);
    if (st === 'paired') { code = ''; consent = false; msg = ['gwPairedNow', 'check']; }
    else if (st === 'unknown_code') msg = ['gwCodeWrong', 'warn'];
    else if (st === 'too_often') msg = ['gwTooOften', 'warn'];
    else if (st === 'need_ok') msg = ['gwOkFirst', 'warn'];
  } catch (e) {
    if (e && e.code === 'offline') msg = ['errOffline', 'warn'];
    // Wel gekoppeld, maar klaarzetten lukte niet: dat gaat bij de volgende synchronisatie vanzelf
    else if (W.watchOn()) { code = ''; msg = ['gwPairedNow', 'check']; }
  }
  busy = false;
  checked = 0;
  toast(t(msg[0]), msg[1]);
  render();
};

A.wSyncNow = async () => {
  if (busy) return;
  busy = true;
  render();
  await runWatch({ manual: true });
  busy = false;
  checked = 0;
  if (route.name === 'garmin') render();
};

A.wUnpair = async () => {
  const ok = await confirmDialog({ title: t('gwUnpairQ'), text: t('gwUnpairText'), ok: t('gwUnpair'), danger: true });
  if (!ok) return;
  try {
    await W.unpair();
  } catch (e) {
    toast(errText(e), 'warn');
    return;
  }
  toast(t('gwUnpaired'));
  render();
};
