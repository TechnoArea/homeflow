// Piezas de interfaz: constructor de elementos, hojas (sheets), avisos e íconos.
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function toast(msg, ms = 2200) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

const openSheets = new Set();
export function closeSheets() { for (const close of openSheets) close(true); }

/** Hoja que sube desde abajo, estilo iOS. Devuelve { el, close }. */
export function sheet(title, body, { onClose, tall = false } = {}) {
  const root = document.getElementById('sheet-root');
  let closed = false;
  const close = (immediate = false) => {
    if (closed) return;
    closed = true;
    openSheets.delete(close);
    wrap.classList.remove('open');
    if (immediate === true) wrap.remove();
    else setTimeout(() => wrap.remove(), 260);
    onClose?.();
    document.removeEventListener('keydown', esc);
  };
  const esc = e => { if (e.key === 'Escape') close(); };
  const panel = h('div', { class: 'sheet' + (tall ? ' tall' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'grab' }),
    h('header', {}, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Cerrar', onclick: close }, icon('x'))),
    h('div', { class: 'sheet-body' }, body));
  const wrap = h('div', { class: 'sheet-wrap', onclick: e => { if (e.target === wrap) close(); } }, panel);
  root.append(wrap);
  openSheets.add(close);
  requestAnimationFrame(() => { if (!closed) wrap.classList.add('open'); });
  document.addEventListener('keydown', esc);
  setTimeout(() => { if (!closed) panel.querySelector('input,button.primary')?.focus(); }, 280);
  return { el: panel, close };
}

export function confirmSheet(title, text, okLabel, cancelLabel) {
  return new Promise(res => {
    let done = false;
    const s = sheet(title, [
      h('p', { class: 'muted' }, text),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn', onclick: () => { done = true; s.close(); res(false); } }, cancelLabel),
        h('button', { class: 'btn primary', onclick: () => { done = true; s.close(); res(true); } }, okLabel))
    ], { onClose: () => { if (!done) res(false); } });
  });
}

const P = {
  meal: '<path d="M4 13h16a8 8 0 0 1-16 0z"/><path d="M9 9c0-1.5 1-2 1-3.5M13 9c0-1.5 1-2 1-3.5"/>',
  lunch: '<rect x="3.5" y="7" width="17" height="12" rx="3"/><path d="M12 7v12M3.5 12.5H12M9 7V5.5h6V7"/>',
  receipt: '<path d="M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3z"/><path d="M9 8h6M9 11.5h6M9 15h3.5"/>',
  bell: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  chef: '<path d="M7.5 14.5A3.8 3.8 0 0 1 8 7a4.5 4.5 0 0 1 8 0 3.8 3.8 0 0 1 .5 7.5V19h-9z"/><path d="M7.5 16.5h9"/>',
  sparkle: '<path d="M10 3.5 11.8 9 17 10.8l-5.2 1.8L10 18l-1.8-5.4L3 10.8 8.2 9z"/><circle cx="18" cy="5" r="1.6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l-2.5 2.5"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 9.5h16M8.5 3v4M15.5 3v4M8 13h.01M12 13h.01M16 13h.01M8 16.5h.01M12 16.5h.01"/>',
  fridge: '<rect x="6" y="3" width="12" height="18" rx="2.5"/><path d="M6 10h12M9 6v2M9 13v3"/>',
  apple: '<path d="M12 7.5c-1.6-1.2-5.5-1.3-6.5 2.5-.9 3.6 1.6 9.5 4 9.5 1.2 0 1.6-.6 2.5-.6s1.3.6 2.5.6c2.4 0 4.9-5.9 4-9.5-1-3.8-4.9-3.7-6.5-2.5z"/><path d="M12 7.5c0-2 1-3.5 3-4"/>',
  leaf: '<path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14z"/><path d="M5 19 13 11"/>',
  meat: '<path d="M14.5 4.5c3 0 5 2.3 5 5 0 4-4.5 6.5-8 6.5l-3 3a2 2 0 1 1-2.8-2.8l3-3c0-3.5 2.5-8.7 5.8-8.7z"/>',
  milk: '<path d="M8 3h8v3l2 3v12H6V9l2-3z"/><path d="M6 13h12"/>',
  bread: '<path d="M5 11a4 4 0 0 1 2-7.5h10A4 4 0 0 1 19 11v8.5H5z"/>',
  spray: '<path d="M8 9h7v11.5H8zM9.5 9V6h4v3M13.5 6l4-1.5M17.5 7h1.5M17.5 9.5l1.3.8"/>',
  box: '<path d="M4 8 12 4l8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
  snow: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/>',
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/><path d="M10 19.5v-5h4v5"/>',
  cart: '<path d="M3 4h2.2l2.3 11.2h10.6L20.5 8H6.4"/><circle cx="9.5" cy="19" r="1.4"/><circle cx="17" cy="19" r="1.4"/>',
  kitchen: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M5 10h14M8.5 6.5v1.5M8.5 13v3"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M16 12.5h2.5M3 9.5h18M6 6l9-2.5 1.2 2.5"/>',
  more: '<circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M7 9v6M10 9v6M13 9v6M16.5 9v6"/>',
  bolt: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>', search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
  user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c1.2-3.6 4-5.2 7-5.2s5.8 1.6 7 5.2"/>',
  tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1 1 0 0 1 0 1.4l-7.3 7.3a1 1 0 0 1-1.4 0z"/><circle cx="8" cy="8" r="1.4"/>',
  cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-8 6 6 0 0 0-11.6 1.5A3.3 3.3 0 0 0 7 18.5z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5z"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>', out: '<path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14M10 16l-4-4 4-4M6 12h10"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'
};
export function icon(name, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'ic ' + cls);
  s.innerHTML = P[name] || ''; return s;
}

// Color e ícono por categoría para las miniaturas de la lista
const CATS = [
  [/frut/i, 'apple', 'bg-green'], [/verdur|vegetal|ensalad/i, 'leaf', 'bg-teal'],
  [/carne|pollo|pescad|res|cerdo|meat/i, 'meat', 'bg-red'], [/l[aá]cte|leche|queso|huevo|yogur|dairy/i, 'milk', 'bg-blue'],
  [/pan|granos|arroz|harina|cereal|pasta|bakery/i, 'bread', 'bg-orange'], [/limpi|cleaning|aseo/i, 'spray', 'bg-purple'],
  [/ba[nñ]o|higien|personal/i, 'spray', 'bg-pink'], [/congel|frozen/i, 'snow', 'bg-blue'], [/snack|lonch|merienda/i, 'box', 'bg-orange']
];
export function catThumb(category, big = false) {
  const m = CATS.find(([re]) => re.test(category || '')) || [null, 'box', 'bg-slate'];
  return h('span', { class: (big ? 'thumb ' : 'cat ') + m[2] }, icon(m[1]));
}
