// "Werkt alles goed op Android?" (1.14.2): kaartje op Training en een meldscherm dat via het deelmenu verstuurt.
// Er gaat niets naar een server: de gebruiker ziet wat er meegaat en kiest zelf de ontvanger.
// Alleen op Android; op de iPhone en de computer doet dit bestand niets.
import { A, IN, CH, route } from './core.js';
import { t } from './i18n.js';
import { esc, icon } from './util.js';
import { openSheet, closeSheet, toast } from './ui.js';
import { isAndroid, standalone } from './device.js';
import { onOldHost } from './move.js';
import { resizeImage } from './visual.js';
import { VERSION } from './changelog.js';

const FIRST = 'gymbie-android-first'; // wanneer Gymbie hier voor het eerst openging
const DONE = 'gymbie-android-feedback'; // 'ok', 'sent' of 'x': kaartje niet meer tonen
const WAIT = 30 * 60 * 1000; // eerst iets kunnen proberen

const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* privémodus */ } };

// ---------- Kaartje ----------
let due = false;
// Bij elke keer openen (ook terugkomen uit de achtergrond): is dit een latere keer dan de eerste?
function checkDue() {
  if (read(DONE)) { due = false; return; }
  const first = +read(FIRST) || 0;
  if (!first) write(FIRST, String(Date.now()));
  else if (Date.now() - first > WAIT) due = true;
}

export function feedbackNotice() {
  if (!due || read(DONE) || route.name !== 'home') return '';
  return `<div class="move-banner fb-banner">${icon('phone')}<div class="mb-body"><b>${t('fbTitle')}</b>
    <p>${t('fbText')}</p>
    <div class="mb-btns"><button class="btn small primary" data-a="fbOk">${t('fbOk')}</button><button class="btn small secondary" data-a="fbReport">${t('fbBad')}</button></div></div>
    <button class="mb-x" data-a="fbHide" aria-label="${t('close')}">${icon('x', 'sm')}</button></div>`;
}
const drop = () => { const b = document.querySelector('.fb-banner'); if (b) b.remove(); };
const answered = (v) => { write(DONE, v); due = false; drop(); };

export function initFeedback() {
  if (!isAndroid || onOldHost()) return;
  checkDue();
  deviceInfo().then((x) => { info = x; });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    checkDue();
    const main = document.querySelector('#app > main');
    if (main && !main.querySelector('.move-banner')) main.insertAdjacentHTML('afterbegin', feedbackNotice());
  });
}

A.fbOk = () => { answered('ok'); toast(t('fbThanks'), 'check'); };
A.fbHide = () => answered('x');

// ---------- Gegevens van het toestel ----------
// Chrome verbergt het type en de Android-versie in de gewone browsernaam ("Android 10; K"); die vragen we dan apart op.
function baseInfo() {
  const ua = navigator.userAgent || '';
  const m = /Android 10; K\)/.test(ua) ? null : ua.match(/Android (\d+)[^;)]*(?:;\s*([^;)]+))?/);
  const model = m && m[2] ? m[2].replace(/\s*Build\/.*$/, '').trim() : '';
  const known = [['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Edge', /EdgA\/(\d+)/], ['Opera', /OPR\/(\d+)/], ['Firefox', /Firefox\/(\d+)/], ['Chrome', /Chrome\/(\d+)/]];
  const b = known.find(([, re]) => re.test(ua));
  return { model: /^(Mobile|Tablet|K)$/.test(model) ? '' : model, android: m ? m[1] : '', browser: b ? `${b[0]} ${ua.match(b[1])[1]}` : '' };
}
async function deviceInfo() {
  const x = baseInfo();
  const d = navigator.userAgentData;
  if (!d || d.platform !== 'Android' || !d.getHighEntropyValues) return x;
  try {
    const h = await d.getHighEntropyValues(['model', 'platformVersion']);
    if (h.model) x.model = h.model;
    if (h.platformVersion) x.android = h.platformVersion.split('.')[0];
  } catch (e) { /* dan zonder */ }
  return x;
}
let info = isAndroid ? baseInfo() : null;

const infoLines = () => [
  [info.model, info.android ? `Android ${info.android}` : 'Android'].filter(Boolean).join(' · '),
  [info.browser, t(standalone() ? 'fbAsApp' : 'fbInBrowser')].filter(Boolean).join(' · '),
  `Gymbie ${VERSION}`,
];

// ---------- Meldscherm ----------
let rep = null; // concept; blijft staan als je het deelmenu of het scherm sluit
let sharing = false;

const reportText = () => [t('fbMsgHead'), rep.text.trim(), '', ...infoLines()].filter((x, i) => i === 2 || x).join('\n');

function shotHTML() {
  const pick = (cls, label) => `<label class="btn ${cls}">${icon('upload', 'sm')} ${label}<input type="file" accept="image/*" class="vh" data-ch="fbShot"></label>`;
  if (!rep.blob) return pick('secondary btn-block', t('fbShotAdd'));
  return `<div class="fb-thumb"><img src="${rep.url}" alt=""><div class="fb-thumb-btns">${pick('secondary', t('fbShotOther'))}<button class="btn danger-ghost" data-a="fbShotDel">${icon('trash', 'sm')} ${t('delete')}</button></div></div>
    <p class="hint">${t('fbCopied')}</p>`;
}
const refreshShot = () => { const el = document.querySelector('.fb-shot'); if (el) el.innerHTML = shotHTML(); };
function setShot(blob) {
  if (rep.url) URL.revokeObjectURL(rep.url);
  rep.blob = blob;
  rep.url = blob ? URL.createObjectURL(blob) : '';
  refreshShot();
}

A.fbReport = () => {
  if (!info) return;
  rep = rep || { text: '', blob: null, url: '' };
  openSheet(`<h3 class="sheet-title">${t('fbReport')}</h3>
    <label class="field"><span>${t('fbWhat')}</span><textarea id="fb-text" rows="4" maxlength="1000" placeholder="${esc(t('fbWhatPh'))}" data-in="fbText">${esc(rep.text)}</textarea></label>
    <div class="fb-shot">${shotHTML()}</div>
    <div class="fb-info"><b>${t('fbSends')}</b>${infoLines().map((x) => `<span>${esc(x)}</span>`).join('')}</div>
    <button class="btn primary btn-block" data-a="fbShare">${icon('share', 'sm')} ${t('fbShare')}</button>
    <p class="hint center">${t('fbWho')}</p>`, { cls: 'form-sheet' });
};
IN.fbText = (el) => { if (rep) rep.text = el.value; };
CH.fbShot = async (el) => {
  const f = el.files && el.files[0];
  el.value = '';
  if (!f || !rep) return;
  try {
    // Verkleinen scheelt data en haalt meteen verborgen gegevens (zoals een locatie) uit het bestand
    const blob = await resizeImage(f, 1600);
    if (!blob) throw new Error('resize');
    if (rep) setShot(blob);
  } catch (e) { toast(t('photoFailed')); }
};
A.fbShotDel = () => setShot(null);

const copy = async (text) => { try { await navigator.clipboard.writeText(text); return true; } catch (e) { return false; } };
async function copyInstead(text) {
  const ok = await copy(text);
  if (ok) answered('sent');
  toast(t(ok ? 'fbCopyOnly' : 'fbNoShare'), ok ? 'copy' : 'warn');
}

A.fbShare = async () => {
  if (sharing || !rep) return;
  if (!rep.text.trim() && !rep.blob) {
    toast(t('fbEmpty'));
    const el = document.getElementById('fb-text');
    if (el) el.focus();
    return;
  }
  const text = reportText();
  if (!navigator.share) { await copyInstead(text); return; }
  const data = { title: t('fbMsgHead'), text };
  const file = rep.blob ? new File([rep.blob], 'gymbie-android.jpg', { type: 'image/jpeg' }) : null;
  const withFile = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
  if (withFile) {
    data.files = [file];
    copy(text); // sommige apps nemen bij een foto de tekst niet over
  }
  sharing = true;
  try {
    await navigator.share(data);
  } catch (e) {
    // Deelmenu gesloten: alles laten staan. Iets anders: dan via kopiëren.
    if (!e || e.name !== 'AbortError') await copyInstead(text);
    return;
  } finally { sharing = false; }
  answered('sent');
  if (rep.url) URL.revokeObjectURL(rep.url);
  rep = null;
  if (document.getElementById('fb-text')) closeSheet();
  toast(t(file && !withFile ? 'fbAddShot' : 'fbThanks'), 'check');
};
