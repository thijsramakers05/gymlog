// Op wat voor toestel draait Gymbie? (1.14.1)
// Geen imports uit de app, zodat elk bestand dit mag gebruiken.
const ua = navigator.userAgent || '';

export const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAndroid = !isIOS && /Android/i.test(ua);

// Geopend via het icoon (als app) in plaats van in een browsertab
export const standalone = () => navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches);

// Chrome op Android 14+ laat bij alleen image/* de camera weg. Met een extra (onbekend) type staat die keuze er weer bij.
export const IMG_ACCEPT = isAndroid ? 'image/*,android/allowCamera' : 'image/*';
