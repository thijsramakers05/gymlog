import { S } from './store.js';
import { t } from './i18n.js';

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const clone = (o) => JSON.parse(JSON.stringify(o));
export const DAY = 864e5;

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

export const locale = () => (S.settings.lang === 'en' ? 'en-GB' : 'nl-NL');

export function parseNum(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
}

export function fmtNum(n) {
  if (n == null || n === '' || !isFinite(n)) return '';
  const s = String(Math.round(n * 1000) / 1000);
  return S.settings.lang === 'en' ? s : s.replace('.', ',');
}

// Tijd van een cardioblok: 20 min of 12:30 min
export const fmtMin = (sec) => `${sec % 60 ? fmtRest(sec) : sec / 60} min`;
// Minuten zoals je ze typt: 20, 12,5 of 12:30 → seconden
export function parseMin(v) {
  const m = String(v || '').trim().match(/^(\d{1,3}):([0-5]\d)$/);
  const n = m ? +m[1] * 60 + +m[2] : Math.round((parseNum(v) || 0) * 60);
  return n > 0 ? Math.min(n, 36000) : null;
}
// Cardioblok in een workout (1.35.0): 20 min · 10 km/u · 1%, of 15 min · stand 8
export function fmtBlock(s) {
  const p = [
    s.sec ? fmtMin(s.sec) : '',
    s.kmh ? `${fmtNum(s.kmh)} ${t('kmh')}` : '',
    s.inc ? `${fmtNum(s.inc)}%` : '',
    s.lvl != null ? t('lvlN', { n: fmtNum(s.lvl) }) : '',
  ].filter(Boolean);
  return p.length ? p.join(' · ') : '—';
}

export function fmtSet(s) {
  if (s && s.type === 'c') return fmtBlock(s);
  if (!s || (s.kg == null && s.reps == null)) return '—';
  const plus = '+'.repeat(s.plus || 0);
  const kg = s.kg != null ? fmtNum(s.kg) + plus : (plus || '–');
  return s.reps != null ? `${kg} × ${s.reps}` : `${kg} kg`;
}

export const fmtBig = (n) => Math.round(n || 0).toLocaleString(locale());
export const pad = (n) => String(n).padStart(2, '0');

export function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function fmtDurShort(ms) {
  const m = Math.round((ms || 0) / 60000);
  if (m < 60) return t('minShort', { m });
  return t('hourMin', { h: Math.floor(m / 60), m: m % 60 });
}

export const fmtRest = (sec) => `${Math.floor(sec / 60)}:${pad(Math.max(0, sec) % 60)}`;

export function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function weekStart(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export function addDays(ts, n) {
  const d = new Date(ts);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

export function isoWeek(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - w1) / DAY - 3 + ((w1.getDay() + 6) % 7)) / 7);
}

export function fmtDate(ts, year) {
  const o = { day: 'numeric', month: 'short' };
  if (year) o.year = 'numeric';
  return new Date(ts).toLocaleDateString(locale(), o);
}
export const fmtDateLong = (ts) => new Date(ts).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
export const fmtTime = (ts) => new Date(ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });

export function relDay(ts) {
  const d = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY);
  if (d <= 0) return t('today');
  if (d === 1) return t('yesterday');
  if (d < 7) return t('daysAgo', { n: d });
  if (d < 14) return t('weekAgo');
  if (d < 60) return t('weeksAgo', { n: Math.floor(d / 7) });
  return fmtDate(ts, true);
}

export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const dateStrToTs = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return y ? new Date(y, (m || 1) - 1, d || 1).getTime() : startOfDay(Date.now());
};

// Naam-normalisatie voor het herkennen van oefeningen en gyms
export function normName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
    .join(' ');
}
export const sortKey = (s) => normName(s).split(' ').sort().join(' ');
export const compact = (s) => normName(s).replace(/ /g, '');

export function debounce(fn, ms) {
  let tm;
  return (...a) => { clearTimeout(tm); tm = setTimeout(() => fn(...a), ms); };
}

const P = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chevL: '<path d="M15 5l-7 7 7 7"/>',
  chevR: '<path d="M9 5l7 7-7 7"/>',
  chevD: '<path d="M6 9l6 6 6-6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  more: '<circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
  dumbbell: '<path d="M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>',
  clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2.5h5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 20.5c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  swap: '<path d="M7 4L3.5 7.5 7 11M3.5 7.5H17M17 13l3.5 3.5L17 20M20.5 16.5H7"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 01-8 0V4zM8 6H4.5v1.5A3.5 3.5 0 008 11M16 6h3.5v1.5A3.5 3.5 0 0116 11M12 13v4M8.5 20.5h7M10 17h4v3.5h-4z"/>',
  note: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  grip: '<path d="M5 8h14M5 12h14M5 16h14"/>',
  sort: '<path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4"/>',
  upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M4.5 15v4.5h15V15"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M4.5 15v4.5h15V15"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.5 3.5 5.5 3.5 8.5s-1.1 6-3.5 8.5c-2.4-2.5-3.5-5.5-3.5-8.5s1.1-6 3.5-8.5z"/>',
  scale: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 10a5 5 0 017 0M12 10.5l1.5-2"/>',
  flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.3 2.4-5.4 3.6-8.3.5 1.7 1.4 2.8 2.7 3.4.2-2.6 1.3-5 3.4-6.9.3 3.3 3.3 5.9 3.3 10.2C18.5 17.6 16 21 12 21z"/>',
  snow: '<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.6 4.6L12 7l2.4-2.4M9.6 19.4L12 17l2.4 2.4"/>',
  lock: '<rect x="5.5" y="10.5" width="13" height="10" rx="2.5"/><path d="M8.5 10.5V7.8a3.5 3.5 0 017 0v2.7"/>',
  unlock: '<rect x="5.5" y="10.5" width="13" height="10" rx="2.5"/><path d="M8.5 10.5V6.8a3.5 3.5 0 016.6-1.6"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
  chart: '<path d="M4 19.5h16M7 16v-5M12 16V7M17 16v-8"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V5.5A1.5 1.5 0 0014.5 4h-9A1.5 1.5 0 004 5.5v9A1.5 1.5 0 005.5 16H8"/>',
  phone: '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.5v.5"/>',
  share: '<path d="M12 3.5v11M8 7.5l4-4 4 4M6 11H5v9.5h14V11h-1"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4M9.5 2.5h5"/>',
  warn: '<path d="M12 4L2.8 19.5h18.4L12 4zM12 10v4.5M12 17v.5"/>',
  users: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 19.5c.9-3.4 3.4-5.3 6.5-5.3s5.6 1.9 6.5 5.3M15.5 5.2a3.4 3.4 0 010 6.6M17.5 14.6c2 .7 3.4 2.4 4 4.9"/>',
  userPlus: '<circle cx="10" cy="8" r="3.8"/><path d="M3 19.5c.9-3.5 3.6-5.5 7-5.5s6.1 2 7 5.5M19 8v6M16 11h6"/>',
  cloud: '<path d="M7 18.5h10.5a4 4 0 00.6-7.95A5.5 5.5 0 007.5 9.2 4.66 4.66 0 007 18.5z"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 4.5v4h-4"/>',
  logout: '<path d="M14 4.5h4.5a1.5 1.5 0 011.5 1.5v12a1.5 1.5 0 01-1.5 1.5H14M10 16.5L5.5 12 10 7.5M5.5 12H15"/>',
  camera: '<path d="M4 8.5A1.5 1.5 0 015.5 7h2.3l1.5-2.2h5.4L16.2 7h2.3A1.5 1.5 0 0120 8.5v9a1.5 1.5 0 01-1.5 1.5h-13A1.5 1.5 0 014 17.5z"/><circle cx="12" cy="13" r="3.4"/>',
  cable: '<circle cx="12" cy="6" r="3"/><path d="M12 2.5V3M15 6v10M11.5 20.5h7L15 16z"/>',
  thumb: '<path d="M7.5 10.5v9.5M7.5 10.5L11 3.5c1.6 0 2.6 1.2 2.3 2.8l-.5 3.2h5.4a1.8 1.8 0 011.8 2.1l-1.2 6.6a2.2 2.2 0 01-2.2 1.8H7.5M7.5 10.5h-3v9.5h3"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15zM10 20.5a2 2 0 004 0"/>',
  send: '<path d="M20.5 3.5L10 14M20.5 3.5l-6.5 17-3.5-7.5-7.5-3.5z"/>',
  chat: '<path d="M20.5 11.5a8 8 0 01-11.6 7.1L4 20l1.4-4.4A8 8 0 1120.5 11.5z"/>',
  food: '<path d="M12 7.6c-1.6-1.2-3.8-1.5-5.5-.5C4 8.6 3.9 12.2 5 15c1.1 2.9 3.2 5.5 5.2 5.5.8 0 1.2-.4 1.8-.4s1 .4 1.8.4c2 0 4.1-2.6 5.2-5.5 1.1-2.8 1-6.4-1.5-7.9-1.7-1-3.9-.7-5.5.5zM12 7.6c0-2.1.9-3.6 2.9-4.1"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z"/>',
  palette: '<path d="M12 3.5a8.5 8.5 0 000 17c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.7 1.7-1.7h2.1a3.9 3.9 0 003.9-3.9c0-4-3.8-7.3-8.5-7.3z"/><circle cx="7.6" cy="11.2" r="1.1"/><circle cx="10.2" cy="7.4" r="1.1"/><circle cx="14.6" cy="7.6" r="1.1"/>',
  // Cardio en planning
  run: '<circle cx="15.5" cy="4.5" r="2"/><path d="M13 8.5l-2 5M13 8.5L9.5 9.8 8 12.5M13 8.5l2.6 2.8 3-.4M11 13.5l3 2.6-.6 4.6M11 13.5l-3 3H4.5"/>',
  bike: '<circle cx="5.5" cy="16" r="3.5"/><circle cx="18.5" cy="16" r="3.5"/><path d="M5.5 16h5.5L9 9.2zM9 9.2h7l2.5 6.8M11 16l5-6.8M16 9.2l-.8-2.7H18M7.5 6.8h3"/>',
  swim: '<circle cx="17.5" cy="8.5" r="2"/><path d="M5 13l5-4.5 3.5 3.2M2.5 17c1.5 0 2.3-1.2 3.8-1.2s2.3 1.2 3.8 1.2 2.3-1.2 3.8-1.2 2.3 1.2 3.8 1.2 2.3-1.2 3.8-1.2M2.5 21c1.5 0 2.3-1.2 3.8-1.2s2.3 1.2 3.8 1.2 2.3-1.2 3.8-1.2 2.3 1.2 3.8 1.2 2.3-1.2 3.8-1.2"/>',
  moon: '<path d="M19.5 14.6A8 8 0 019.4 4.5a8 8 0 1010.1 10.1z"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0112 7.3a4.3 4.3 0 017.5 2.5C19.5 15.4 12 20 12 20z"/>',
  route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h8a3.5 3.5 0 000-7H8a3.5 3.5 0 010-7h8"/>',
  split: '<path d="M12 21v-6.5a3 3 0 00-.9-2.1L5 6.5M12 14.5a3 3 0 01.9-2.1L19 6.5M5 11V6.5h4.5M19 11V6.5h-4.5"/>',
  gauge: '<path d="M4.2 17.5a8.5 8.5 0 1115.6 0M12 13.5l4-4.5"/>',
  watch: '<rect x="6.5" y="6.5" width="11" height="11" rx="3"/><path d="M9 6.5l.7-3.5h4.6l.7 3.5M9 17.5l.7 3.5h4.6l.7-3.5M12 9.5V12l1.6 1.2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/><circle cx="12" cy="12" r="6.5"/>',
  // Productgroepen (voeding)
  box: '<path d="M4 7.5l8-4 8 4v9l-8 4-8-4z"/><path d="M4 7.5l8 4 8-4M12 11.5v9"/>',
  potato: '<path d="M7.5 6.5c3-2.6 8.6-2 10.6 1.4 2 3.4.4 8.3-3 10.3-3.5 2-8.6 1.3-10.3-2.1C3.3 13 4.5 9.1 7.5 6.5z"/><path d="M9.5 10h.01M14.5 9.5h.01M12 14.5h.01"/>',
  grain: '<path d="M12 21V8M12 12.5c-2.5 0-4-1.5-4-4 2.5 0 4 1.5 4 4zM12 12.5c2.5 0 4-1.5 4-4-2.5 0-4 1.5-4 4zM12 17.5c-2.5 0-4-1.5-4-4 2.5 0 4 1.5 4 4zM12 17.5c2.5 0 4-1.5 4-4-2.5 0-4 1.5-4 4zM12 8c-1.3-1-1.3-3 0-4.5 1.3 1.5 1.3 3.5 0 4.5z"/>',
  carrot: '<path d="M16 8a4.1 4.1 0 00-5.8 0L3.5 20.5 16 13.8A4.1 4.1 0 0016 8zM16 8l3-3M16 8l4 .5M16 8l-.5-4M9.5 11.5l1.5 1.5M7.2 15.3l1.3 1.3"/>',
  egg: '<path d="M12 3.5c3.5 0 6.5 5.5 6.5 10a6.5 6.5 0 01-13 0c0-4.5 3-10 6.5-10z"/>',
  meat: '<path d="M15.5 3.5a5 5 0 015 5c0 3.6-3 6.5-6.5 6.5h-1l-3.3 3.3a1.9 1.9 0 11-2.6 2.6 1.9 1.9 0 11-2.6-2.6 1.9 1.9 0 112.6-2.6L10.4 12.4V11c0-4.2 2-7.5 5.1-7.5z"/>',
  fish: '<path d="M21 12c-2-3.5-5-5.5-8.5-5.5S6.5 8.7 5 12c1.5 3.3 4 5.5 7.5 5.5S19 15.5 21 12zM5 12L2.5 8.5v7z"/><path d="M16.5 11h.01"/>',
  pea: '<path d="M4 20C4 11.5 11.5 4 20 4c0 8.5-7.5 16-16 16z"/><circle cx="9" cy="15" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="15" cy="9" r="1.4"/>',
  leaf: '<path d="M6 18C6 10 11 5 19.5 4.5 19 13 14 18 6 18zM6 18l-2 2.5M6 18l7-7"/>',
  nut: '<path d="M4.5 10.5c0-3.2 3.4-5.5 7.5-5.5s7.5 2.3 7.5 5.5zM12 5V2.5M6.5 10.5c0 5 2.5 8.8 5.5 10.5 3-1.7 5.5-5.5 5.5-10.5"/>',
  bread: '<path d="M6 20.5V11a3.5 3.5 0 01-.5-6.8C7 3.6 9.5 3.5 12 3.5s5 .1 6.5.7A3.5 3.5 0 0118 11v9.5z"/>',
  cookie: '<circle cx="12" cy="12" r="8.5"/><path d="M9 9h.01M14.5 8.5h.01M15.5 14h.01M10 15.5h.01M12.5 12h.01"/>',
  milk: '<path d="M7.5 9l2-4.5h5l2 4.5v11.5h-9zM7.5 9h9M9.5 4.5v-2h5v2"/>',
  cheese: '<path d="M3.5 18V11.5L16.5 5.5l4 6V18z"/><path d="M3.5 11.5h17"/><circle cx="9" cy="14.8" r="1.2"/><circle cx="15.5" cy="14.5" r="1"/>',
  drop: '<path d="M12 3.5s6 6.6 6 11a6 6 0 01-12 0c0-4.4 6-11 6-11z"/>',
  bowl: '<path d="M3.5 12h17a8.5 8.5 0 01-17 0zM9 20.5h6M9.5 8.5c0-1.5 1-2 1-3.5M13.5 8.5c0-1.5 1-2 1-3.5"/>',
  candy: '<circle cx="12" cy="12" r="4"/><path d="M8.6 10L4 7.5v9L8.6 14M15.4 10L20 7.5v9L15.4 14"/>',
  wine: '<path d="M7.5 3.5h9c0 4.6-1.6 8-4.5 8s-4.5-3.4-4.5-8zM12 11.5v9M8.5 20.5h7"/>',
  glass: '<path d="M6 7.5h12l-1.5 13h-9zM13 7.5l2-4.5h3"/>',
  jar: '<path d="M7 8h10v10.5a2 2 0 01-2 2H9a2 2 0 01-2-2zM7.5 3.5h9V8h-9zM7 12.5h10"/>',
};

export function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}
