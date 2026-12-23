// Router, actie-register en de vaste onderdelen (tabbalk, balk 'workout bezig').
import { S } from './store.js';
import { t } from './i18n.js';
import { esc, icon, fmtDur } from './util.js';
import { applyTheme } from './theme.js';
import { backClosesLayer } from './layers.js';

export const A = {};   // klik-acties: data-a="naam"
export const IN = {};  // input-events: data-in="naam"
export const CH = {};  // change-events: data-ch="naam"

const views = {};
export function registerView(name, fn, opts = {}) { views[name] = { fn, ...opts }; }

export let route = { name: 'home', params: [] };
let depth = 0;
const scrollMem = {};
let lastKey = null;

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, ...params] = h.split('/');
  return { name: name || 'home', params: params.map(decodeURIComponent) };
}

export function go(path, replace) {
  const h = '#/' + path;
  if (replace) history.replaceState(null, '', h);
  else { history.pushState(null, '', h); depth++; }
  onRoute();
}

export function back(fallback = 'home') {
  if (depth > 0) history.back();
  else go(fallback, true);
}

// Haakje dat vóór elke routewissel kan ingrijpen (bijv. inloglinks uit e-mails)
let preRoute = null;
export function setPreRoute(fn) { preRoute = fn; }

function onRoute() {
  if (preRoute) preRoute();
  if (lastKey != null) scrollMem[lastKey] = window.scrollY;
  route = parseHash();
  const key = location.hash;
  render({ y: scrollMem[key] || 0 });
}

export function initRouter() {
  window.addEventListener('popstate', () => {
    // Terug terwijl er een venster openstaat: alleen het venster sluiten, dit scherm blijft (niet bij links uit e-mails)
    if (lastKey != null && /^(#\/.*)?$/.test(location.hash) && backClosesLayer()) { history.pushState(null, '', lastKey || '#/home'); return; }
    depth = Math.max(0, depth - 1);
    onRoute();
  });
  route = parseHash();
  render({ y: 0 });
}

// Optionele melding bovenaan de hoofdschermen (bijv. verhuisd naar een nieuwe link)
let notice = null;
export function setNotice(fn) { notice = fn; }
const NOTICE_ROUTES = ['home', 'history', 'friends', 'food', 'profile'];

export function render(opts = {}) {
  applyTheme(); // kleuren kunnen ook via de sync veranderd zijn (doet niets als er niets veranderde)
  const v = views[route.name] || views.home;
  const y = opts.y != null ? opts.y : window.scrollY;
  const html = v.fn(...route.params);
  const app = document.getElementById('app');
  const top = notice && NOTICE_ROUTES.includes(route.name) ? notice() : '';
  const bar = v.noTabs ? '' : activeBar();
  app.innerHTML = `<main class="screen ${v.cls || ''}">${top}${html}</main>${v.noTabs ? '' : bar + tabbar(v.tab)}`;
  document.body.classList.toggle('has-active', !!bar);
  window.scrollTo(0, y);
  if (v.after) v.after(...route.params);
  lastKey = location.hash;
}

// Rood bolletje op een tab (bijv. nieuwe vriendschapsverzoeken)
const badges = {};
export function setBadge(tab, n) {
  if ((badges[tab] || 0) === n) return;
  badges[tab] = n;
  const b = document.querySelector(`.tab[data-r="${tab}"] .tab-badge`);
  if (b) { b.textContent = n; b.hidden = !n; }
}

function tabbar(active) {
  const tabs = [
    ['home', 'dumbbell', 'tabTraining'],
    ['history', 'calendar', 'tabHistory'],
    ['friends', 'users', 'tabFriends'],
    ['food', 'food', 'tabFood'],
    ['profile', 'user', 'tabProfile'],
  ];
  return `<nav class="tabbar">${tabs.map(([r, ic, k]) => `<button class="tab ${active === r ? 'on' : ''}" data-a="tab" data-r="${r}"><span class="tab-ic">${icon(ic)}<span class="tab-badge" ${badges[r] ? '' : 'hidden'}>${badges[r] || ''}</span></span><span>${t(k)}</span></button>`).join('')}</nav>`;
}

// Balk als er een training op je horloge loopt en hier nog niet (zie views/live.js)
let offerBar = () => '';
export function setOfferBar(fn) { offerBar = fn; }

// Alleen de balk vernieuwen, de rest van het scherm blijft staan (je kunt net aan het typen zijn)
export function drawBar() {
  const v = views[route.name] || views.home;
  document.querySelectorAll('.active-bar').forEach((x) => x.remove());
  if (v.noTabs) return;
  const html = activeBar();
  const nav = document.querySelector('.tabbar');
  if (nav && html) nav.insertAdjacentHTML('beforebegin', html);
  document.body.classList.toggle('has-active', !!html);
}

function activeBar() {
  const w = S.active;
  if (!w) return offerBar();
  return `<button class="active-bar" data-a="resumeWo"><span class="ab-dot"></span><span class="ab-name">${esc(w.name)}</span><span class="ab-time" data-tick="el">${fmtDur(Date.now() - w.start)}</span><span class="ab-rest" data-tick="restlabel"></span>${icon('chevR', 'sm')}</button>`;
}

A.tab = (el) => {
  const r = el.dataset.r;
  if (route.name === r) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  depth = 0;
  scrollMem['#/' + r] = scrollMem['#/' + r] || 0;
  go(r, true);
};
A.back = (el) => back((el && el.dataset.to) || 'home');
A.go = (el) => go(el.dataset.to);
