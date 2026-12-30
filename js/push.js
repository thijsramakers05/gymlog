// Pushmeldingen: "rust voorbij" en "te lange pauze tussen sets", ook als je telefoon op slot staat.
// Een web-app kan op de achtergrond geen timers laten lopen. Daarom zet de app bij elke wijziging
// "wekkers" op de server (Supabase); de server stuurt de melding als een wekker afloopt.
// Staat de app open als de rusttimer afloopt, dan piept de app zelf en wist hij de wekker meteen.
import { S, persist } from './store.js';
import * as cloud from './cloud.js';
import { t } from './i18n.js';
import { exName } from './logic.js';
import { fmtNum, fmtBlock } from './util.js';
import { isIOS, standalone } from './device.js';

// Tijden in seconden. doomTitle/doomBody leeg = standaardtekst (in de taal van de app).
const DEFAULTS = {
  on: false, rest: true, pause: true, pauseSec: 240,
  doom: false, doomSec: 300, doomTitle: '', doomBody: '',
  comment: true, kudos: true,
  friend: true, thread: true, update: true, // 1.26.0: trainingen van vrienden, gesprekken die je volgt, updates
};
export const notif = () => {
  const saved = S.settings.notif || {};
  const n = { ...DEFAULTS, ...saved };
  if (saved.pauseSec == null && saved.pauseMin) n.pauseSec = saved.pauseMin * 60; // van 1.6.0 (hele minuten)
  delete n.pauseMin;
  return n;
};
export function setNotif(patch) {
  S.settings.notif = { ...notif(), ...patch };
  persist('settings');
}

// 80 → "1:20", 240 → "4"
export function minText(sec) {
  const s = Math.max(0, Math.round(sec / 5) * 5);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m}:${String(r).padStart(2, '0')}` : String(m);
}

export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

// Toestand voor het instellingenscherm
export function state() {
  if (!supported()) return isIOS && !standalone() ? 'install' : 'unsupported';
  if (!cloud.loggedIn()) return 'login';
  if (Notification.permission === 'denied') return 'denied';
  return notif().on && Notification.permission === 'granted' ? 'on' : 'off';
}
const canSend = () => state() === 'on';

// ---------- Sleutels ----------
function unb64u(str) {
  let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64u(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

class PushError extends Error {
  constructor(code) { super(code); this.code = code; }
}

let pubKey = null;
async function publicKey() {
  if (!pubKey) pubKey = await cloud.rpc('push_public_key');
  if (!pubKey) throw new PushError('unavailable');
  return pubKey;
}
// Alvast ophalen (bijv. bij het openen van Profiel), zodat aanzetten direct reageert
export function prefetchKey() {
  if (!pubKey && supported() && cloud.loggedIn()) publicKey().catch(() => {});
}

async function subscription(key) {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const cur = sub && sub.options && sub.options.applicationServerKey;
  if (sub && cur && b64u(cur) !== key) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
  return sub;
}

// Voorkeuren van dit toestel gaan mee naar de server (welke soorten aan of uit, taal van de meldingen)
const prefs = () => {
  const n = notif();
  return { comment: !!n.comment, kudos: !!n.kudos, friend: !!n.friend, thread: !!n.thread, update: !!n.update, lang: S.settings.lang === 'en' ? 'en' : 'nl' };
};
async function register(sub) {
  const j = sub.toJSON();
  await cloud.rpc('push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_prefs: prefs() });
}

// Na het wisselen van reacties/kudos of taal: opnieuw doorgeven
export async function syncPrefs() {
  if (!canSend()) return;
  try { await register(await subscription(await publicKey())); } catch (e) { ensured = false; }
}

// Aanzetten: moet direct vanuit een tik gebeuren (iOS vraagt dan om toestemming)
export async function enablePush() {
  if (!supported()) throw new PushError('unsupported');
  if (!cloud.loggedIn()) throw new PushError('login');
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') throw new PushError('denied');
  const sub = await subscription(await publicKey());
  await register(sub);
  setNotif({ on: true });
  ensured = true;
  lastSent = {};
  syncTimers(true);
}

export async function disablePush() {
  setNotif({ on: false });
  lastSent = {};
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) {
      const ep = sub.endpoint;
      await sub.unsubscribe().catch(() => {});
      if (cloud.loggedIn()) await cloud.rpc('push_unsubscribe', { p_endpoint: ep });
    }
  } catch (e) { /* offline: de server ruimt het toestel later zelf op */ }
}

// Bij het starten / inloggen: abonnement controleren en zo nodig vernieuwen
let ensured = false;
export async function ensurePush() {
  if (ensured || !canSend()) return;
  ensured = true;
  try {
    await register(await subscription(await publicKey()));
    lastSent = {};
    syncTimers(true);
  } catch (e) {
    ensured = false;
  }
}
cloud.onStatus(() => {
  if (!cloud.loggedIn()) { ensured = false; pubKey = null; return; }
  if (!ensured) ensurePush();
});

// ---------- Teksten ----------
function nextSet(w) {
  let last = null;
  let lastT = -1;
  w.items.forEach((it) => it.sets.forEach((s) => {
    if (s.done && (s.doneAt || 0) >= lastT) { lastT = s.doneAt || 0; last = it; }
  }));
  let order = w.items;
  if (last) {
    // Superset: eerst de volgende oefening in dezelfde groep, anders dezelfde oefening
    const group = last.supersetId ? w.items.filter((x) => x.supersetId === last.supersetId) : [last];
    const i = group.indexOf(last);
    order = group.slice(i + 1).concat(group.slice(0, i + 1), w.items);
  }
  for (const it of order) {
    const i = it.sets.findIndex((s) => !s.done);
    if (i >= 0) return { it, i };
  }
  return null;
}

function setText(s) {
  if (s.type === 'c') return s.sec ? fmtBlock(s) : '';
  const kg = s.kg != null ? `${fmtNum(s.kg)}${'+'.repeat(s.plus || 0)} kg` : '';
  if (s.reps == null) return kg;
  return kg ? `${kg} × ${s.reps}` : `${s.reps} reps`;
}

export function nextText(w) {
  const n = nextSet(w);
  if (!n) return '';
  const s = n.it.sets[n.i];
  const parts = [exName(n.it.exerciseId), t(s.type === 'c' ? 'pushBlockNofM' : 'pushSetNofM', { n: n.i + 1, m: n.it.sets.length })];
  const st = setText(s);
  if (st) parts.push(st);
  return parts.join(' · ');
}

// ---------- Doomscroll-melding: eigen tekst met invullers ----------
export const doomTemplate = () => {
  const n = notif();
  return { title: n.doomTitle || t('doomDefTitle'), body: n.doomBody || t('doomDefBody') };
};
// {min} = tijd sinds je laatste set, {volgende}/{next} = volgende set, {oefening}/{exercise} = volgende oefening
export function fillDoom(text, vals) {
  return String(text || '').replace(/\{(min|volgende|next|oefening|exercise)\}/gi, (_, k) => {
    const key = k.toLowerCase();
    if (key === 'min') return vals.min;
    if (key === 'volgende' || key === 'next') return vals.next;
    return vals.ex;
  }).replace(/\s+/g, ' ').trim();
}
function doomVals(w, sec) {
  const n = nextSet(w);
  let ex = n ? exName(n.it.exerciseId) : '';
  if (!ex && w.items.length) ex = exName(w.items[w.items.length - 1].exerciseId);
  return { min: minText(sec), next: nextText(w) || t('doomNextDone'), ex };
}
// Voorbeeld voor de instellingen (met je lopende workout als die er is)
export function doomPreview(sec) {
  const tpl = doomTemplate();
  const vals = S.active ? doomVals(S.active, sec) : { min: minText(sec), next: t('doomSampleNext'), ex: t('doomSampleEx') };
  return { title: fillDoom(tpl.title, vals) || 'Gymbie', body: fillDoom(tpl.body, vals) };
}

// ---------- Wekkers berekenen ----------
const anyDone = (w) => w.items.some((it) => it.sets.some((s) => s.done));

export function plan(w = S.active, now = Date.now()) {
  const n = notif();
  const p = { rest: null, pause: null, doom: null };
  if (!w) return p;
  const next = nextText(w);
  const r = w.rest;
  // Op de achtergrond een afgelopen rust laten staan: die melding verstuurt de server (of heeft hij al verstuurd)
  const hidden = document.visibilityState === 'hidden';
  if (n.rest && r && !r.fired && (r.end > now || hidden)) {
    p.rest = { at: r.end, title: t('pushRestTitle'), body: next ? t('pushNext', { next }) : t('pushAllDone') };
  }
  let last = w.start;
  w.items.forEach((it) => it.sets.forEach((s) => { if (s.done && s.doneAt > last) last = s.doneAt; }));
  // Nooit tijdens de rust; ten vroegste een minuut na het einde ervan
  const restEnd = r && !r.fired ? r.end : w.restEnd || 0;
  // Is cardio aan de beurt, dan sta je op de loopband: pas daarna telt de pauze (tijd nog leeg = geen melding)
  const nx = nextSet(w);
  const blk = nx && nx.it.sets[nx.i].type === 'c' ? nx.it.sets[nx.i] : null;
  const busy = !blk ? 0 : blk.sec ? blk.sec * 1000 : Infinity;
  const when = (sec) => { const at = Math.max(last + sec * 1000, restEnd + 60000) + busy; return at < Infinity ? at : 0; };
  if (n.pause) {
    const at = when(n.pauseSec);
    if (at > now) {
      const min = minText((at - last) / 1000);
      const lead = t(anyDone(w) ? 'pushPauseBody' : 'pushPauseStart', { min });
      const tail = next ? t('pushNext', { next }) : anyDone(w) ? t('pushAllDone') : '';
      p.pause = { at, title: t('pushPauseTitle'), body: tail ? `${lead} ${tail}` : lead };
    }
  }
  if (n.doom) {
    const at = when(n.doomSec);
    if (at > now) {
      const tpl = doomTemplate();
      const vals = doomVals(w, (at - last) / 1000);
      p.doom = { at, title: fillDoom(tpl.title, vals).slice(0, 100) || 'Gymbie', body: fillDoom(tpl.body, vals).slice(0, 300) };
    }
  }
  // Op hetzelfde moment: alleen de Doomscroll-melding
  if (p.pause && p.doom && Math.abs(p.pause.at - p.doom.at) < 1000) p.pause = null;
  return p;
}

// ---------- Naar de server ----------
// Per soort onthouden wat de server al heeft; alleen echte wijzigingen versturen
// (zo wordt een al verstuurde melding nooit opnieuw gezet).
let lastSent = {};
let chain = Promise.resolve();
let debounce = null;

async function sendPlan() {
  if (!canSend()) return;
  const p = plan();
  const now = Date.now();
  const body = {};
  const keys = {};
  for (const k of ['rest', 'pause', 'doom']) {
    const key = JSON.stringify(p[k]);
    if (lastSent[k] === key) continue;
    keys[k] = key;
    const v = p[k];
    body[k] = v ? { in: Math.max(0, (v.at - now) / 1000), title: v.title, body: v.body } : null;
  }
  if (!Object.keys(body).length) return;
  Object.assign(lastSent, keys);
  try {
    const ok = await cloud.rpc('push_timers_set', { p: body });
    if (ok === false) { ensured = false; lastSent = {}; ensurePush(); }
  } catch (e) {
    Object.keys(keys).forEach((k) => { if (lastSent[k] === keys[k]) delete lastSent[k]; });
  }
}

// Na elke wijziging aanroepen; now = meteen (anders kort wachten en samenvoegen)
export function syncTimers(now = false) {
  if (!canSend()) return;
  clearTimeout(debounce);
  const run = () => { chain = chain.then(sendPlan).catch(() => {}); return chain; };
  if (now) return run();
  debounce = setTimeout(run, 400);
  return null;
}

// Testmelding; custom = { title, body } (bijv. de Doomscroll-melding met je eigen tekst)
export async function sendTest(custom) {
  const msg = custom ? { title: String(custom.title || 'Gymbie').slice(0, 100), body: String(custom.body || '').slice(0, 300) } : { title: t('pushTestTitle'), body: t('pushTestBody') };
  const body = { test: { in: 1, ...msg } };
  let ok = await cloud.rpc('push_timers_set', { p: body });
  if (ok === false) {
    ensured = false;
    await register(await subscription(await publicKey()));
    ensured = true;
    ok = await cloud.rpc('push_timers_set', { p: body });
  }
  if (ok === false) throw new PushError('unavailable');
}

// Tik op een melding terwijl de app al open was: de service worker stuurt ons hierheen
export function listenForClicks(open) {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type === 'open' && typeof d.hash === 'string') open(d.hash);
  });
}
