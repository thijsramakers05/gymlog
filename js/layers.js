// Terugknop van Android: eerst het bovenste venster sluiten (sheet, dialoog, scanner), dan pas een scherm terug.
// - Chrome, Edge en Samsung Internet hebben CloseWatcher: die vangt de terugknop of terugveeg ook op als er geen
//   vorig scherm is (anders zou de app dichtgaan). Op de computer werkt Esc hiermee ook.
// - Andere browsers: core.js vraagt bij 'popstate' of er nog een venster openstaat (backClosesLayer).
// Op de iPhone doet dit niets.
import { isIOS } from './device.js';

const layers = [];

// Venster aanmelden; cancel = sluiten zonder keuze. Geeft een functie terug om het weer af te melden.
export function addLayer(cancel) {
  const layer = { cancel, watcher: null };
  layers.push(layer);
  if (!isIOS && 'CloseWatcher' in window) {
    try {
      layer.watcher = new window.CloseWatcher();
      layer.watcher.onclose = () => { layer.watcher = null; if (layers.includes(layer)) layer.cancel(); };
    } catch (e) { layer.watcher = null; }
  }
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
    if (layer.watcher) { const w = layer.watcher; layer.watcher = null; w.onclose = null; w.destroy(); }
  };
}

// Terug via de geschiedenis terwijl er een venster openstaat: alleen dat venster sluiten
export function backClosesLayer() {
  if (isIOS || !layers.length) return false;
  layers[layers.length - 1].cancel();
  return true;
}
