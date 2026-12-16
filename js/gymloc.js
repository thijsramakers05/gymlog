// Gym kiezen op locatie (1.15.0).
// Alles blijft op dit toestel: de plek van een gym staat in localStorage en niet in je account,
// want vrienden met wie je deelt kunnen je gyms zien. Je eigen locatie gaat nergens heen.
// Alleen als Gymbie open is (een web-app kan niet op de achtergrond kijken waar je bent).
import { S, persist } from './store.js';
import { A, render, route } from './core.js';
import { t } from './i18n.js';
import { actionSheet, choose, toast } from './ui.js';
import { gymName } from './logic.js';
import { onOldHost } from './move.js';

const LOCS = 'gymbie-gym-locs'; // { gymId: { lat, lng, acc, at } }
const AUTO = 'gymbie-gym-auto'; // 'off' = uitgezet; anders aan
const ASK = 'gymbie-gym-loc-ask'; // { gymId: 'no' of tijdstip tot wanneer niet vragen }
const PAUSE = 'gymbie-gym-auto-pause'; // tot wanneer niet zelf wisselen (na zelf kiezen of ongedaan maken)
const EVERY = 10 * 60 * 1000; // hoogstens eens per 10 minuten kijken
const HOLD = 3 * 60 * 60 * 1000; // zelf een gym gekozen: 3 uur niet overschrijven
const LATER = 7 * 24 * 60 * 60 * 1000; // "Later": een week niet opnieuw vragen
const NEAR = 150; // meter, plus de onnauwkeurigheid van de meting (max 250 m)

const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const readJ = (k) => { try { return JSON.parse(read(k) || 'null') || {}; } catch (e) { return {}; } };
const write = (k, v) => { try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) { /* privémodus */ } };

export const geoOk = () => !!navigator.geolocation && !onOldHost();
export const locOf = (gymId) => readJ(LOCS)[gymId] || null;
export const autoOn = () => read(AUTO) !== 'off';

export function forgetGym(gymId) {
  const all = readJ(LOCS);
  if (!all[gymId]) return;
  delete all[gymId];
  write(LOCS, all);
}

// Zelf een andere gym gekozen: dat even respecteren
export const markManual = () => write(PAUSE, String(Date.now() + HOLD));

function dist(a, b) {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

const position = (precise) => new Promise((res, rej) => navigator.geolocation.getCurrentPosition(
  (p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0) }),
  rej,
  precise ? { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 } : { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60 * 1000 },
));

async function permState() {
  try { return (await navigator.permissions.query({ name: 'geolocation' })).state; } catch (e) { return 'unknown'; }
}

// ---------- Plek van een gym opslaan ----------
export async function saveHere(gymId) {
  if (!geoOk()) { toast(t('locNone'), 'warn'); return false; }
  toast(t('locFinding'), 'pin');
  try {
    const p = await position(true);
    if (p.acc > 1000) { toast(t('locVague'), 'warn'); return false; }
    const all = readJ(LOCS);
    all[gymId] = { ...p, at: Date.now() };
    write(LOCS, all);
    toast(t('locSaved', { gym: gymName(gymId) }), 'check');
    if (route.name === 'gyms') render();
    return true;
  } catch (e) {
    toast(t(e && e.code === 1 ? 'locDenied' : 'locFailed'), 'warn');
    return false;
  }
}

// Eén keer per gym vragen, bij het starten van een workout (dan ben je er meestal)
export async function offerSaveLoc() {
  const gid = S.settings.gymId;
  if (!geoOk() || !gid || !autoOn() || locOf(gid) || !S.gyms.some((g) => g.id === gid)) return;
  const ask = readJ(ASK);
  if (ask[gid] === 'no' || +ask[gid] > Date.now()) return;
  if (await permState() === 'denied') return;
  if (document.querySelector('.dlg-wrap, .sheet-wrap:not(.closing)')) return;
  const v = await choose({
    title: t('locAskTitle'),
    text: t('locAskText', { gym: gymName(gid) }),
    options: [
      { label: t('locAskYes'), value: 'yes', primary: true },
      { label: t('later'), value: null },
      { label: t('locAskNo'), value: 'no' },
    ],
  });
  if (v === 'yes') { await saveHere(gid); return; }
  ask[gid] = v === 'no' ? 'no' : Date.now() + LATER;
  write(ASK, ask);
}

// ---------- Zelf de gym kiezen als je ergens bent ----------
let lastCheck = 0;
let busy = false;
// Alleen op Training, zonder lopende workout en zonder open venster: dan verspringt er niets onder je vingers
const calm = () => route.name === 'home' && !S.active && !document.querySelector('.dlg-wrap, .sheet-wrap:not(.closing)');

export async function autoCheck() {
  if (busy || !geoOk() || !autoOn() || !calm()) return;
  if (Date.now() - lastCheck < EVERY || +read(PAUSE) > Date.now()) return;
  const locs = readJ(LOCS);
  const gyms = S.gyms.filter((g) => locs[g.id]);
  if (!gyms.length) return;
  if (await permState() === 'denied') return;
  busy = true;
  lastCheck = Date.now();
  try {
    const p = await position(false);
    if (p.acc > 1000) return;
    const near = gyms.map((g) => ({ g, d: dist(p, locs[g.id]) }))
      .filter((x) => x.d <= NEAR + Math.min(p.acc, 250))
      .sort((a, b) => a.d - b.d)[0];
    if (!near || near.g.id === S.settings.gymId || !calm() || +read(PAUSE) > Date.now()) return;
    const prev = S.settings.gymId;
    S.settings.gymId = near.g.id;
    persist('settings');
    render();
    toast(t('locSwitched', { gym: near.g.name }), 'pin', {
      label: t('undo'),
      fn: () => {
        markManual();
        S.settings.gymId = prev;
        persist('settings');
        render();
      },
    });
  } catch (e) {
    // Geen locatie (geweigerd, binnen geen signaal): niets doen
  } finally {
    busy = false;
  }
}

export function initGymLoc() {
  if (!geoOk()) return;
  setTimeout(autoCheck, 800);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(autoCheck, 500); });
}

// ---------- Profiel › Gyms ----------
A.gymLoc = async (el) => {
  const g = S.gyms.find((x) => x.id === el.dataset.id);
  if (!g) return;
  const has = !!locOf(g.id);
  const v = await actionSheet({
    title: g.name,
    sub: has ? t('locSet') : t('locNotSet'),
    options: [
      { label: t(has ? 'locUpdateHere' : 'locSaveHere'), value: 'here', icon: 'pin' },
      has ? { label: t('locClear'), value: 'clear', icon: 'trash', danger: true } : null,
    ].filter(Boolean),
  });
  if (v === 'here') saveHere(g.id);
  else if (v === 'clear') { forgetGym(g.id); toast(t('locCleared'), 'check'); render(); }
};
A.gymAutoToggle = () => {
  write(AUTO, autoOn() ? 'off' : 'on');
  render();
};
