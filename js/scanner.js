// Barcodescanner: camera + ZXing (WebAssembly, staat in vendor/zxing). Wordt pas geladen als je de scanner opent.
// Safari op de iPhone heeft geen ingebouwde BarcodeDetector, daarom deze bibliotheek.
import { t } from './i18n.js';
import { icon } from './util.js';
import { addLayer } from './layers.js';

let zx = null;
async function loadZx() {
  if (zx) return zx;
  const mod = await import('../vendor/zxing/reader/index.js');
  const wasm = new URL('../vendor/zxing/zxing_reader.wasm', import.meta.url).href;
  // Nooit van een CDN laden: het wasm-bestand staat in de app zelf
  await mod.prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? wasm : prefix + path) }, fireImmediately: true });
  zx = mod;
  return mod;
}

const OPTS = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'], tryHarder: true, tryRotate: true, tryInvert: false, maxNumberOfSymbols: 1 };
const okCode = (s) => /^\d{8}$|^\d{12,14}$/.test(s);

// Geeft de gescande code terug, 'manual' (zelf intypen) of null (geannuleerd)
export function scanBarcode() {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'scan-wrap';
    wrap.innerHTML = `<video class="scan-video" playsinline muted autoplay></video>
      <div class="scan-shade"><div class="scan-frame"><i></i></div></div>
      <div class="scan-top"><button class="scan-x" data-s="close" aria-label="${t('cancel')}">${icon('x')}</button><span>${t('scanTitle')}</span><span></span></div>
      <div class="scan-bottom"><p class="scan-msg">${t('scanStarting')}</p><button class="btn secondary" data-s="manual">${icon('note', 'sm')} ${t('scanManual')}</button></div>`;
    document.getElementById('overlay-root').appendChild(wrap);
    document.body.classList.add('noscroll');
    const video = wrap.querySelector('video');
    const msg = wrap.querySelector('.scan-msg');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let stream = null;
    let done = false;
    let timer = null;

    const finish = (val) => {
      if (done) return;
      done = true;
      release();
      clearTimeout(timer);
      if (stream) stream.getTracks().forEach((tr) => tr.stop());
      document.removeEventListener('visibilitychange', onHide);
      wrap.classList.add('closing');
      setTimeout(() => wrap.remove(), 200);
      if (!document.querySelector('.sheet-wrap')) document.body.classList.remove('noscroll');
      resolve(val);
    };
    const release = addLayer(() => finish(null)); // terugknop = annuleren
    // App naar de achtergrond: camera uit. Niet tijdens de toestemmingsvraag (die kan de pagina ook even verbergen).
    const onHide = () => { if (document.hidden && stream) finish(null); };
    document.addEventListener('visibilitychange', onHide);
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      e.preventDefault();
      finish(b.dataset.s === 'manual' ? 'manual' : null);
    });

    async function loop() {
      if (done) return;
      try {
        if (video.readyState >= 2 && video.videoWidth) {
          // Alleen het middenstuk (het kader) lezen: sneller en minder kans op een verkeerde code
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const cw = Math.round(vw * 0.86);
          const ch = Math.round(Math.min(vh * 0.5, cw * 0.62));
          const sx = Math.round((vw - cw) / 2);
          const sy = Math.round((vh - ch) / 2);
          const k = Math.min(1, 900 / cw);
          canvas.width = Math.round(cw * k);
          canvas.height = Math.round(ch * k);
          ctx.drawImage(video, sx, sy, cw, ch, 0, 0, canvas.width, canvas.height);
          const res = await zx.readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), OPTS);
          const hit = (res || []).find((r) => r.text && okCode(r.text) && !r.error);
          if (hit && !done) { finish(hit.text); return; }
        }
      } catch (e) { /* volgende frame */ }
      timer = setTimeout(loop, 90);
    }

    (async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nocam');
        const [s] = await Promise.all([
          navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }),
          loadZx(),
        ]);
        if (done) { s.getTracks().forEach((tr) => tr.stop()); return; }
        stream = s;
        video.srcObject = s;
        await video.play().catch(() => {});
        msg.textContent = t('scanHint');
        loop();
      } catch (e) {
        if (done) return;
        msg.textContent = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? t('scanDenied') : t('scanNoCamera');
        wrap.classList.add('no-cam');
      }
    })();
  });
}
