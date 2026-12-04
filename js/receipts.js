import { h, sheet, toast } from './ui.js';
import { t, money, shortDate } from './i18n.js';
import { sb, S, intelligence, storeById, refresh } from './store.js';

const maxImageBytes = 1_500_000;
const note = text => h('p', { class: 'muted small' }, text);
const button = (text, onclick, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick }, text);
const field = (label, input) => {
  input.setAttribute('aria-label', label);
  return h('label', { class: 'receipt-field' }, h('span', { class: 'muted small' }, label), input);
};
const option = (value, text) => h('option', { value }, text);
const receiptCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
});
const dateInChicago = time => {
  const parts = Object.fromEntries(receiptCalendar.formatToParts(new Date(time)).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join('-');
};
const receiptDay = receipt => shortDate(dateInChicago(receipt.purchased_at || receipt.created_at));
const nameOf = receipt => receipt.store_label || storeById(receipt.store_id)?.name || t('receipts');

async function jpeg(file) {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = h('canvas', {
      width: Math.max(1, Math.round(img.naturalWidth * scale)), height: Math.max(1, Math.round(img.naturalHeight * scale))
    });
    const draw = canvas.getContext('2d');
    draw.fillStyle = '#fff';
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.7, 0.55]) {
      const url = canvas.toDataURL('image/jpeg', quality);
      if (url.startsWith('data:image/jpeg;base64,') && url.length < maxImageBytes * 4 / 3) return url;
    }
    throw new Error('receipt_image_invalid');
  } finally {
    URL.revokeObjectURL(src);
  }
}

function openDetail(receipt, back) {
  const body = h('div', { class: 'receipt-form' },
    note(receiptDay(receipt)),
    h('h3', {}, money(receipt.total)),
    receipt.line_items?.length ? h('ul', { class: 'receipt-lines' }, receipt.line_items.map(line =>
      h('li', {}, line.description, line.price_cents == null ? '' : ' · ' + money(line.price_cents / 100)))) : null);
  if (receipt.file_path?.startsWith(S.household.id + '/')) {
    const photo = h('div');
    const show = button(t('receipt_view_photo'), async () => {
      show.disabled = true;
      const { data, error } = await sb.storage.from('receipts').createSignedUrl(receipt.file_path, 300);
      if (error || !data?.signedUrl) {
        show.disabled = false;
        toast(t('receipt_load_error'));
        return;
      }
      photo.replaceChildren(h('img', { class: 'receipt-photo', src: data.signedUrl, alt: t('receipt_photo') }),
        h('a', { class: 'btn wide', href: data.signedUrl, target: '_blank', rel: 'noopener noreferrer' }, t('receipt_view_photo')));
    }, 'wide');
    photo.append(show);
    body.append(photo);
  }
  body.append(button(t('receipt_back'), () => { dialog.close(true); back(); }, 'wide'));
  const dialog = sheet(nameOf(receipt), body, { tall: true });
}

export function openReceipts() {
  const household = S.household?.id;
  if (!household) return;
  const list = h('div', { class: 'glass list' }, h('p', { class: 'muted pad' }, t('loading')));
  const online = navigator.onLine;
  const add = button(t('receipt_new'), () => { dialog.close(true); openDraft(); }, 'primary wide');
  add.disabled = !online || !S.period;
  const dialog = sheet(t('receipts'), h('div', { class: 'receipt-form' },
    add, !online ? note(t('receipt_online')) : !S.period ? note(t('no_open_week')) : null, list), { tall: true });
  if (!online) {
    list.replaceChildren(h('p', { class: 'muted pad' }, t('receipt_online')));
    return;
  }
  sb.from('receipts').select('id,store_id,store_label,total,purchased_at,created_at,file_path,line_items')
    .eq('household_id', household).order('purchased_at', { ascending: false }).order('created_at', { ascending: false }).limit(50)
    .then(({ data, error }) => {
      if (error || !data?.length) {
        list.replaceChildren(h('p', { class: 'muted pad' }, t(error ? 'receipt_load_error' : 'receipt_empty')));
        return;
      }
      list.replaceChildren(...data.map(receipt => h('button', {
        type: 'button', class: 'row receipt-row',
        onclick: () => { dialog.close(true); openDetail(receipt, openReceipts); }
      }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, nameOf(receipt)),
        h('span', { class: 'row-sub' }, receiptDay(receipt))),
      h('span', { class: 'price' }, money(receipt.total)))));
    });
}

function openDraft() {
  const period = S.period;
  const household = S.household.id;
  const today = dateInChicago(Date.now());
  const status = h('p', { class: 'muted small', role: 'status' });
  const store = h('select', {}, option('', t('receipt_other_store')), S.stores.map(s => option(s.id, s.name)));
  const merchant = h('input', { maxlength: 100, required: true, autocomplete: 'off' });
  const merchantField = field(t('receipt_store_name'), merchant);
  const date = h('input', { type: 'date', required: true, value: today, min: period.starts_on, max: today < period.ends_on ? today : period.ends_on });
  const total = h('input', { type: 'number', inputmode: 'decimal', min: '0.01', max: '999999.99', step: '0.01', required: true });
  const reference = h('input', { type: 'text', maxlength: 60, autocomplete: 'off' });
  const receiptImg = h('img', { class: 'receipt-photo', alt: t('receipt_photo'), hidden: true });
  const lines = h('div', { class: 'receipt-form' });
  const estimates = h('div', { class: 'receipt-form' });
  const requestId = crypto.randomUUID();
  let image;
  let busy = false;
  let readLines = [];

  function renderEstimates() {
    merchantField.hidden = Boolean(store.value);
    merchant.required = !store.value;
    const candidates = store.value ? S.expenses.filter(e => e.kind === 'estimated' && !e.superseded_by &&
      !e.exclude_from_household && e.period_id === period.id && e.store_id === store.value) : [];
    estimates.replaceChildren(...(candidates.length ? [note(t('receipt_estimates')), ...candidates.map(e =>
      h('label', { class: 'receipt-check' }, h('input', { type: 'checkbox', value: e.id }),
        e.description + ' · ' + money(e.amount ?? Number(e.quantity) * Number(e.unit_price) * (1 + Number(e.tax_rate_pct) / 100))))
    ] : []));
  }
  store.addEventListener('change', renderEstimates);

  function showLines(found) {
    readLines = found.map(line => {
      const price = h('input', { type: 'number', inputmode: 'decimal', min: 0, max: '999999.99', step: '0.01',
        value: line.price_cents == null ? '' : (line.price_cents / 100).toFixed(2) });
      const product = h('select', {}, option('', t('receipt_unlinked')), S.products.map(p => option(p.id, p.name)));
      return { description: line.description, price, product };
    });
    lines.replaceChildren(...(readLines.length ? [h('h3', {}, t('receipt_items')), note(t('receipt_items_hint')),
      ...readLines.map(({ description, price, product }) => h('div', { class: 'glass pad receipt-form' },
        h('strong', {}, description), field(t('receipt_unit_price'), price), field(t('receipt_match'), product)))] : []));
  }

  const picker = h('input', { type: 'file', accept: 'image/*', 'aria-label': t('receipt_choose'), onchange: async () => {
    if (!picker.files[0] || busy) return;
    setBusy(true);
    try {
      const converted = await jpeg(picker.files[0]);
      image = converted.split(',')[1];
      receiptImg.src = converted;
      receiptImg.hidden = false;
      showLines([]);
      status.textContent = '';
    } catch { status.textContent = t('receipt_image_invalid'); }
    finally { picker.value = ''; setBusy(false); }
  } });
  const scan = button(t('receipt_read'), async () => {
    if (!image || busy) return;
    setBusy(true);
    status.textContent = t('receipt_reading');
    try {
      const data = await intelligence({ action: 'receipt_scan', requestId: crypto.randomUUID(), image });
      if (data.store_label) {
        const match = S.stores.find(s => s.name.trim().toLowerCase() === data.store_label.trim().toLowerCase());
        merchant.value = data.store_label;
        store.value = match?.id || '';
        renderEstimates();
      }
      if (data.purchase_date) date.value = data.purchase_date;
      if (data.total_cents != null) total.value = (data.total_cents / 100).toFixed(2);
      if (data.reference) reference.value = data.reference;
      showLines(data.lines || []);
      status.textContent = t('receipt_review');
    } catch (error) {
      status.textContent = t(['receipt_unreadable', 'receipt_image_invalid'].includes(error.message) ? error.message : 'receipt_scan_unavailable');
    } finally { setBusy(false); }
  }, 'wide');
  const save = h('button', { type: 'submit', class: 'btn primary wide' }, t('receipt_save'));
  function setBusy(value) {
    busy = value;
    picker.disabled = value;
    scan.disabled = value || !image;
    save.disabled = value;
  }
  const form = h('form', { class: 'receipt-form', onsubmit: async e => {
    e.preventDefault();
    if (busy) return;
    if (date.value < period.starts_on || date.value > period.ends_on || date.value > today) {
      status.textContent = t('receipt_date_outside_period');
      return;
    }
    const reviewed = readLines.map(({ description, price, product }) => ({
      description, price_cents: price.value === '' ? null : Math.round(Number(price.value) * 100),
      product_id: store.value ? product.value || null : null
    }));
    if (reviewed.some(line => line.product_id && line.price_cents === null)) {
      status.textContent = t('receipt_link_price');
      return;
    }
    const checked = Array.from(estimates.querySelectorAll('input:checked'), input => input.value);
    setBusy(true);
    status.textContent = t('receipt_saving');
    try {
      await intelligence({ action: 'receipt_save', requestId, periodId: period.id,
        storeId: store.value || null, storeLabel: store.value ? storeById(store.value)?.name || '' : merchant.value.trim(),
        totalCents: Math.round(Number(total.value) * 100), date: date.value, reference: reference.value.trim() || null,
        estimates: checked, lines: reviewed, ...(image ? { image } : {}) });
    } catch (error) {
      const known = ['receipt_duplicate', 'receipt_date_outside_period', 'receipt_period_closed', 'receipt_estimates_changed',
        'receipt_invalid', 'receipt_image_invalid', 'receipt_conflict'];
      status.textContent = t(known.includes(error.message) ? error.message : 'receipt_save_error');
      setBusy(false);
      return;
    }
    if (S.household?.id !== household) return;
    toast(t('receipt_saved'));
    refresh().catch(() => {});
    if (!closed) {
      dialog.close(true);
      openReceipts();
    }
  } },
    field(t('receipt_choose'), picker), receiptImg, scan, note(t('receipt_manual_hint')),
    field(t('store'), store), merchantField,
    field(t('receipt_date'), date), field(t('receipt_total'), total), field(t('receipt_reference'), reference),
    lines, estimates, status, save,
    button(t('receipt_back'), () => { dialog.close(true); openReceipts(); }, 'wide'));
  let closed = false;
  const dialog = sheet(t('receipt_new'), form, { tall: true, onClose: () => { closed = true; } });
  renderEstimates();
  setBusy(false);
}
