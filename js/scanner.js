// Escáner de códigos de barras con la cámara del iPhone (ZXing, sin instalar nada).
// Linterna cuando el teléfono lo permite. Consulta Open Food Facts para códigos nuevos (sin llave).
import { h, icon } from './ui.js';
import { t } from './i18n.js';

let zx;
async function lib() { return zx ||= await import('../vendor/zxing.js'); }

/** Abre la cámara a pantalla completa y resuelve con el código leído (o null si se cancela). */
export async function scanBarcode() {
  const { BrowserMultiFormatReader, DecodeHintType, BarcodeFormat } = await lib();
  const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128
  ]], [DecodeHintType.TRY_HARDER, true]]);
  const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });

  return new Promise(resolve => {
    const video = h('video', { playsinline: true, muted: true, autoplay: true });
    let controls, torchOn = false, done = false;
    const finish = code => {
      if (done) return; done = true;
      try { controls?.stop(); } catch {}
      overlay.remove(); resolve(code);
    };
    const torchBtn = h('button', { class: 'scan-btn', 'aria-label': t('torch'), onclick: async () => {
      try {
        torchOn = !torchOn;
        await controls?.switchTorch?.(torchOn);
        torchBtn.classList.toggle('on', torchOn);
      } catch { torchBtn.hidden = true; }
    } }, icon('bolt'));
    const overlay = h('div', { class: 'scanner' },
      video,
      h('div', { class: 'scan-frame' }, h('i')),
      h('p', { class: 'scan-hint' }, t('scan_hint')),
      h('div', { class: 'scan-bar' },
        torchBtn,
        h('button', { class: 'scan-btn', 'aria-label': t('close'), onclick: () => finish(null) }, icon('x'))));
    document.body.append(overlay);

    reader.decodeFromConstraints(
      { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
      video,
      (result) => {
        if (!result) return;
        const code = result.getText().replace(/\D/g, '');
        if (code.length >= 6 && code.length <= 14) { navigator.vibrate?.(40); finish(code); }
      }
    ).then(c => {
      controls = c;
      if (!c.switchTorch) torchBtn.hidden = true;
      if (done) c.stop();
    }).catch(err => {
      console.warn(err);
      overlay.querySelector('.scan-hint').textContent = t('camera_error');
      setTimeout(() => finish(null), 2600);
    });
  });
}

/** Busca un código en Open Food Facts. Devuelve { name, brand, quantity } o null. */
export async function lookupFoodFacts(code) {
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,product_name_es,product_name_en,brands,quantity`, { headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    const j = await r.json();
    if (j.status !== 1 || !j.product) return null;
    const p = j.product;
    const name = p.product_name_es || p.product_name || p.product_name_en || '';
    return name ? { name, brand: (p.brands || '').split(',')[0].trim(), quantity: p.quantity || '' } : null;
  } catch { return null; }
}
