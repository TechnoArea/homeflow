// Escáner de códigos de barras con la cámara del iPhone (ZXing, sin instalar nada).
// Linterna cuando el teléfono lo permite y entrada manual como alternativa.
import { h, icon } from './ui.js';
import { t } from './i18n.js';
import { isBarcode } from '../supabase/functions/homeflow-intelligence/food-facts.js';

let zx;
async function lib() { return zx ||= await import('../vendor/zxing.js'); }

/** Abre la cámara a pantalla completa y resuelve con el código leído (o null si se cancela). */
export async function scanBarcode({ emptyPackage = false } = {}) {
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
      try { controls?.stop(); video.srcObject?.getTracks().forEach(track => track.stop()); } catch {}
      overlay.remove(); resolve(code);
    };
    const torchBtn = h('button', { class: 'scan-btn', 'aria-label': t('torch'), onclick: async () => {
      try {
        torchOn = !torchOn;
        await controls?.switchTorch?.(torchOn);
        torchBtn.classList.toggle('on', torchOn);
      } catch { torchBtn.hidden = true; }
    } }, icon('bolt'));
    const entry = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', maxlength: 14,
      'aria-label': t('barcode'), placeholder: t('barcode') });
    const manual = h('form', { class: 'scan-manual', hidden: true, onsubmit: event => {
      event.preventDefault();
      if (isBarcode(entry.value.trim())) return finish(entry.value.trim());
      entry.setCustomValidity(t('invalid_barcode'));
      entry.reportValidity();
    } }, entry, h('button', { class: 'btn primary', type: 'submit' }, t('confirm_product')));
    entry.addEventListener('input', () => entry.setCustomValidity(''));
    const overlay = h('div', { class: 'scanner' },
      video,
      h('div', { class: 'scan-frame' }, h('i')),
      h('p', { class: 'scan-hint', role: 'status' }, t(emptyPackage ? 'scan_hint' : 'scan_product_hint')),
      manual,
      h('div', { class: 'scan-bar' },
        torchBtn,
        h('button', { class: 'btn', onclick: () => {
          controls?.stop(); manual.hidden = false; entry.focus();
        } }, t('manual_barcode')),
        h('button', { class: 'scan-btn', 'aria-label': t('close'), onclick: () => finish(null) }, icon('x'))));
    document.body.append(overlay);

    reader.decodeFromConstraints(
      { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
      video,
      (result, _error, callbackControls) => {
        if (!result || !manual.hidden) return;
        controls = callbackControls || controls;
        const code = result.getText().trim();
        if (isBarcode(code)) { navigator.vibrate?.(40); finish(code); }
      }
    ).then(c => {
      controls = c;
      if (!c.switchTorch) torchBtn.hidden = true;
      if (done || !manual.hidden) c.stop();
    }).catch(() => {
      if (done) return;
      torchBtn.hidden = true;
      overlay.querySelector('.scan-hint').textContent = t('camera_error');
      manual.hidden = false;
    });
  });
}
