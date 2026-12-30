// Kleuren (1.14.0): weergave (automatisch/licht/donker) en kleurenpalet. Sinds 1.36.0 ook de stijl: glas of klassiek.
// Bron van waarheid: S.settings.theme = { mode, pal, style } (gesynct via prefs).
// Kopie in localStorage zodat index.html de kleuren al vóór het eerste beeld goed zet (geen flits).
import { S, persist } from './store.js';

const CACHE = 'gymbie-theme';
export const MODES = ['auto', 'light', 'dark'];
export const STYLES = ['glass', 'classic']; // de eerste is de standaard (ook voor wie nog nooit koos)
// Oudere telefoons (iOS vóór 16.2) kennen color-mix niet: daar altijd klassiek. Zelfde test in index.html.
export const glassOK = !!(window.CSS && CSS.supports && CSS.supports('color', 'color-mix(in srgb, red 50%, blue)'));
// Swatches voor het Kleuren-scherm: [achtergrond, kaart, accent] in licht en donker (gelijk aan css/app.css)
export const PALETTES = [
  { id: 'gymbie', l: ['#f2f2f7', '#ffffff', '#f26b0f'], d: ['#000000', '#141416', '#ff7a1a'] },
  { id: 'nacht', l: ['#dce6f7', '#f7f9ff', '#ef6c1a'], d: ['#0b1224', '#151f38', '#ff8a3d'] },
  { id: 'zon', l: ['#f9eef3', '#ffffff', '#e5484d'], d: ['#1a1024', '#271934', '#ff6b6b'] },
  { id: 'oceaan', l: ['#e6f4f2', '#ffffff', '#0d9488'], d: ['#061a1f', '#0e272e', '#2dd4bf'] },
  { id: 'bos', l: ['#e9f3ec', '#ffffff', '#16a34a'], d: ['#0b1510', '#14241b', '#4ade80'] },
  { id: 'framboos', l: ['#fbeef4', '#ffffff', '#db2777'], d: ['#1a0b13', '#28121e', '#f472b6'] },
];

const valid = (th) => ({
  mode: th && MODES.includes(th.mode) ? th.mode : 'auto',
  pal: th && PALETTES.some((p) => p.id === th.pal) ? th.pal : 'gymbie',
  style: th && STYLES.includes(th.style) ? th.style : 'glass',
});
export const theme = () => valid(S.settings && S.settings.theme);

const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
export const isDark = (th = theme()) => th.mode === 'dark' || (th.mode === 'auto' && !!(mq && mq.matches));

let applied = '';
// Zet data-dark / data-pal / data-glass op <html> en de kleur van de statusbalk. Goedkoop: doet niets als er niets veranderde.
export function applyTheme(force) {
  const th = theme();
  const dark = isDark(th);
  const key = th.pal + (dark ? ':d:' : ':l:') + th.style;
  if (key === applied && !force) return;
  applied = key;
  const root = document.documentElement;
  if (dark) root.setAttribute('data-dark', ''); else root.removeAttribute('data-dark');
  if (th.pal === 'gymbie') root.removeAttribute('data-pal'); else root.setAttribute('data-pal', th.pal);
  if (glassOK && th.style === 'glass') root.setAttribute('data-glass', ''); else root.removeAttribute('data-glass');
  const pal = PALETTES.find((p) => p.id === th.pal);
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
  meta.setAttribute('content', (dark ? pal.d : pal.l)[0]);
  try { localStorage.setItem(CACHE, JSON.stringify(th)); } catch (e) { /* privémodus */ }
}

export function setTheme(patch) {
  S.settings.theme = valid({ ...theme(), ...patch });
  applyTheme();
  persist('settings');
}

// iPhone wisselt tussen licht en donker (bij Automatisch)
if (mq) {
  const onChange = () => applyTheme();
  if (mq.addEventListener) mq.addEventListener('change', onChange); else if (mq.addListener) mq.addListener(onChange);
}
