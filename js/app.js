// HomeFlow · app principal: intro, sesión, pestañas y pantallas.
import { t, setLang, getLang, money, shortDate } from './i18n.js';
import { h, icon, sheet, toast, confirmSheet, catThumb } from './ui.js';
import { APP_VERSION } from './config.js';
import * as D from './store.js';
import { S } from './store.js';
import { scanBarcode, lookupFoodFacts } from './scanner.js';

const view = document.getElementById('view');
const tabs = document.getElementById('tabs');
const TABS = [['home', 'home'], ['shopping', 'cart'], ['kitchen', 'chef'], ['budget', 'wallet'], ['more', 'more']];
const LOCS = ['fridge', 'freezer', 'pantry', 'kitchen', 'cleaning', 'other'];
const ui = { tab: (location.hash.slice(1) || 'home'), shopMode: false, store: 'all', kq: '', kloc: 'all' };

// ================= Intro (primera apertura de cada día) =================
function playIntro(force = false) {
  const key = new Date().toLocaleDateString('en-CA');
  if (!force && localStorage.getItem('hf_intro') === key) return Promise.resolve();
  localStorage.setItem('hf_intro', key);
  const el = document.getElementById('intro'), cr = document.getElementById('credit');
  const text = 'Designed by Juan with help from Vampiren';
  const timers = [];
  return new Promise(res => {
    const end = () => { timers.forEach(clearTimeout); el.classList.add('out'); setTimeout(() => { el.hidden = true; el.classList.remove('go', 'out'); res(); }, 550); };
    el.hidden = false; cr.textContent = ''; void el.offsetWidth; el.classList.add('go');
    [...text].forEach((_, i) => timers.push(setTimeout(() => { cr.textContent = text.slice(0, i + 1); }, 2400 + i * 45)));
    // Al terminar de escribirse, "Vampiren" se ilumina con el degradado de la marca
    timers.push(setTimeout(() => { cr.replaceChildren('Designed by ', h('b', {}, 'Juan'), ' with help from ', h('b', { class: 'vamp' }, 'Vampiren')); }, 2400 + text.length * 45 + 150));
    timers.push(setTimeout(end, 6800));
    el.onclick = end;
  });
}

// ================= Arranque =================
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  setLang(getLang());
  const intro = playIntro();
  D.subscribe(() => render());
  await D.loadSnapshot();
  const user = await D.initAuth(onAuthChange);
  await intro;
  if (!user) return renderLogin();
  startData();
}

async function onAuthChange() {
  if (!S.user) { D.stopRealtime(); return renderLogin(); }
  startData();
}

async function startData() {
  tabs.hidden = false; renderTabs(); render();
  try {
    await D.afterLogin();
    await D.refresh();
    if (S.member?.language && S.member.language !== getLang()) { setLang(S.member.language); renderTabs(); }
    D.startRealtime(); D.flush();
  } catch (e) {
    console.warn(e);
    if (!S.household) view.replaceChildren(errorCard(e));
  }
}

window.addEventListener('hashchange', () => { ui.tab = location.hash.slice(1) || 'home'; renderTabs(); render(); view.scrollTo?.(0, 0); window.scrollTo(0, 0); });
window.addEventListener('hf-sync-error', e => toast(t('error') + ': ' + e.detail, 3500));

// ================= Login =================
function renderLogin() {
  tabs.hidden = true;
  let mode = 'in';
  const email = h('input', { type: 'email', autocomplete: 'username', inputmode: 'email', required: true, placeholder: t('email'), 'aria-label': t('email') });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true, minlength: 6, placeholder: t('password'), 'aria-label': t('password') });
  const msg = h('p', { class: 'muted small', role: 'alert' });
  const submit = h('button', { class: 'btn primary wide', type: 'submit' }, t('sign_in'));
  const swap = h('button', { class: 'link', type: 'button', onclick: () => {
    mode = mode === 'in' ? 'up' : 'in';
    submit.textContent = mode === 'in' ? t('sign_in') : t('sign_up');
    swap.textContent = mode === 'in' ? t('no_account') : t('have_account');
    pass.autocomplete = mode === 'in' ? 'current-password' : 'new-password';
  } }, t('no_account'));
  const form = h('form', { class: 'login glass', onsubmit: async e => {
    e.preventDefault(); submit.disabled = true; msg.textContent = '';
    try {
      if (mode === 'in') await D.signIn(email.value.trim(), pass.value);
      else if (!(await D.signUp(email.value.trim(), pass.value))) msg.textContent = t('check_email');
    } catch (err) { msg.textContent = err.message; }
    submit.disabled = false;
  } },
    h('img', { src: 'assets/hf-logo.webp', alt: 'HomeFlow · Shop smarter. Eat better. Waste less. · Powered by Techno Area', class: 'login-mark' }),
    email, pass, submit, swap, msg,
    h('div', { class: 'lang-switch' }, langBtn('es', 'Español'), langBtn('en', 'English')),
    h('p', { class: 'muted small login-credit' }, 'Designed by ', h('b', {}, 'Juan'), ' with help from ', h('b', { class: 'vamp' }, 'Vampiren')));
  view.replaceChildren(h('section', { class: 'center' }, form));
  function langBtn(l, label) { return h('button', { type: 'button', class: 'chip' + (getLang() === l ? ' on' : ''), onclick: () => { setLang(l); renderLogin(); } }, label); }
}

// ================= Pestañas =================
function renderTabs() {
  tabs.replaceChildren(...TABS.map(([id, ic]) =>
    h('a', { href: '#' + id, class: 'tab' + (ui.tab === id ? ' on' : ''), 'aria-current': ui.tab === id ? 'page' : null }, icon(ic), h('span', {}, t(id)))));
}

function render() {
  if (!S.user) return;
  renderTabs();
  if (!S.ready) return view.replaceChildren(h('section', { class: 'center' }, h('p', { class: 'muted' }, t('loading'))));
  if (!S.household) return view.replaceChildren(h('section', { class: 'center' }, h('div', { class: 'glass pad' }, h('p', {}, t('not_member')), h('button', { class: 'btn', onclick: () => D.signOut() }, t('sign_out')))));
  const y = window.scrollY;
  const screens = { home: Home, shopping: Shopping, kitchen: Kitchen, budget: Budget, more: More };
  view.replaceChildren(statusBar(), (screens[ui.tab] || Home)());
  window.scrollTo(0, y);
}

function statusBar() {
  if (S.online && !S.pending) return h('div');
  return h('div', { class: 'status' }, icon('cloud'), S.online ? `${t('syncing')} ${S.pending} ${t('pending_ops')}` : t('offline'));
}

function errorCard(e) {
  return h('section', { class: 'center' }, h('div', { class: 'glass pad' }, h('p', {}, t('error')), h('p', { class: 'muted small' }, e.message || String(e)), h('button', { class: 'btn primary', onclick: () => startData() }, t('retry'))));
}

// ================= Componentes =================
function budgetCard(big = true) {
  const s = D.summary();
  const pct = s.budget ? Math.min(100, Math.max(0, (s.spent / s.budget) * 100)) : 0;
  const neg = s.remaining < 0;
  return h('div', { class: 'glass budget-card' + (neg ? ' neg' : '') },
    h('div', { class: 'eyebrow' }, `${t('week')} ${shortDate(S.period.starts_on)} – ${shortDate(S.period.ends_on)}`),
    h('div', { class: 'bc-row' },
      h('div', {}, h('div', { class: 'muted small' }, neg ? t('over') : t('left')), h('div', { class: big ? 'big-num' : 'mid-num' }, money(Math.abs(s.remaining)))),
      h('div', { class: 'right muted small' }, `${t('of')} ${money(s.budget)}`)),
    h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: { width: pct + '%' } })),
    h('div', { class: 'bc-foot muted small' },
      h('span', {}, `${t('spent')} ${money(s.spent)}`),
      h('span', {}, `${t('planned')} ${money(s.listTotal)}`)));
}

function header(title, ...actions) { return h('header', { class: 'page-head' }, h('h1', {}, title), h('div', { class: 'head-actions' }, actions)); }

function productLine(p) { return [p.package_label, D.storeById(p.default_store_id)?.name].filter(Boolean).join(' · '); }

// ================= Inicio =================
function Home() {
  const lang = getLang();
  const ds = new Date().toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const dateStr = ds.charAt(0).toUpperCase() + ds.slice(1);
  const out = S.inventory.filter(i => i.status === 'out');
  const low = S.inventory.filter(i => i.status === 'low');
  const unknown = S.inventory.filter(i => i.status === 'unknown');
  const soon = expiringSoon();
  const alerts = out.length + soon.length;
  const head = h('header', { class: 'app-head' },
    h('img', { src: 'assets/hf-mark.png', alt: '' }),
    h('div', { class: 't' }, h('h1', {}, 'HomeFlow'), h('div', { class: 'd' }, dateStr)),
    h('button', { class: 'bell', 'aria-label': t('alerts'), onclick: () => alertsSheet() }, icon('bell'), alerts ? h('b', {}, alerts) : null));
  if (!S.period) return h('section', {}, head, powered());
  const needed = S.items.filter(i => i.status === 'needed' || i.status === 'in_cart');
  const top = needed.map(i => [i, D.productById(i.product_id)]).filter(([, p]) => p)
    .sort((a, b) => (D.invFor(b[1].id)?.status === 'out') - (D.invFor(a[1].id)?.status === 'out')).slice(0, 3);
  return h('section', { class: 'home' },
    head,
    weeklyBudget(),
    intelCard({ out, low, unknown, needed, soon }),
    h('h2', { class: 'sec-title' }, t('to_buy'), needed.length ? h('a', { href: '#shopping' }, `${t('see_all')} (${needed.length})`) : null),
    top.length ? top.map(([it, p]) => {
      const st = D.invFor(p.id)?.status;
      const est = D.itemEstimate(it);
      return h('button', { class: 'feat', onclick: () => { location.hash = 'shopping'; } },
        catThumb(p.category, true),
        h('div', {},
          h('div', { class: 'k' }, D.storeById(it.store_id || p.default_store_id)?.name || p.category),
          h('div', { class: 'n' }, p.name),
          st === 'out' ? h('div', { class: 'warn' }, t('out_at_home')) : st === 'low' ? h('div', { class: 'warn' }, t('low_at_home')) : h('div', { class: 'ok' }, t('on_list')),
          h('div', { class: 'm' }, [p.package_label, est ? money(est) : null].filter(Boolean).join(' · '))));
    }) : h('div', { class: 'glass pad' }, h('p', { class: 'muted', style: { margin: 0 } }, t('list_empty'))),
    h('h2', { class: 'sec-title' }, t('todays_menu')),
    menuCard('meal', 'bg-orange', t('family_dinner')),
    menuCard('lunch', 'bg-pink', t('school_lunch')),
    h('div', { class: 'tiles' },
      tile('fridge', 'c-green', t('smart_pantry'), unknown.length ? `${unknown.length} ${t('to_review')}` : t('review_inventory'), () => { location.hash = 'kitchen'; }),
      tile('scan', 'c-purple', t('scan_out'), t('scan_out_sub'), () => scanFlow()),
      tile('cart', 'c-blue', t('shop_mode'), needed.length ? `${needed.length} ${t('pending_items')}` : t('go_shopping'), () => { ui.shopMode = true; location.hash = 'shopping'; }),
      tile('calendar', 'c-purple', t('meal_planner'), t('plan_week'), () => soonSheet(t('meal_planner'), t('meal_planner_soon'))),
      tile('receipt', 'c-blue', t('scan_receipt'), t('update_purchases'), () => soonSheet(t('scan_receipt'), t('scan_receipt_soon'))),
      tile('clock', 'c-amber', t('rescue_food'), soon.length ? `${soon.length} ${t('expiring')}` : t('use_before'), () => alertsSheet(), soon.length ? ['bg-orange', soon.length] : null)),
    powered());
}
function menuCard(ic, bg, kind) {
  return h('button', { class: 'feat', onclick: () => soonSheet(t('todays_menu'), t('menu_soon')) },
    h('span', { class: 'thumb ' + bg }, icon(ic)),
    h('div', {}, h('div', { class: 'k' }, kind), h('div', { class: 'n' }, t('not_planned')), h('div', { class: 'ok' }, t('tap_to_plan')), h('div', { class: 'm' }, t('menu_hint'))));
}
function soonSheet(title, text) { sheet(title, [h('p', {}, text), h('p', { class: 'muted small' }, t('coming_next'))]); }
const powered = () => h('p', { class: 'powered' }, 'Powered by ', h('b', {}, 'TECHNO AREA'));
function tile(ic, color, title, sub, onclick, badge) {
  return h('button', { class: 'glass tile', onclick }, icon(ic, color), h('b', {}, title), h('span', {}, sub),
    badge ? h('i', { class: 'badge ' + badge[0] }, badge[1]) : null);
}
function weeklyBudget() {
  const s = D.summary(); const neg = s.remaining < 0;
  const pct = s.budget ? Math.min(100, Math.max(0, (s.spent / s.budget) * 100)) : 0;
  return h('div', { class: 'glass wb' + (neg ? ' neg' : '') },
    h('div', { class: 'lab' }, t('weekly_budget')),
    h('div', { class: 'amt' }, h('b', {}, (neg ? '−' : '') + money(Math.abs(s.remaining))), h('span', {}, neg ? t('over_budget') : t('remaining'))),
    h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: { width: pct + '%' } })),
    h('div', { class: 'foot' }, h('span', {}, `${money(s.spent)} ${t('spent_l')}`), h('span', {}, `${money(s.budget)} ${t('budget_l')}`)));
}
function expiringSoon() {
  const lim = new Date(); lim.setDate(lim.getDate() + 3); const iso = lim.toLocaleDateString('en-CA');
  return S.inventory.filter(i => i.expires_on && i.expires_on <= iso && i.status !== 'out');
}
// Resumen calculado con los datos reales del hogar (la IA de recetas llega en la Fase 2)
function intelCard({ out, low, unknown, needed, soon }) {
  const s = D.summary();
  const after = s.remaining - s.listTotal;
  const parts = [];
  const one = (n, k) => t(n === 1 && t(k + 's') !== k + 's' ? k + 's' : k);
  if (out.length) parts.push(h('span', {}, one(out.length, 'i_out_1'), h('b', {}, out.length), one(out.length, 'i_out_2')));
  if (needed.length) parts.push(h('span', {}, t('i_list_1'), h('b', {}, money(s.listTotal)), after >= 0 ? [t('i_left_1'), h('b', {}, money(after)), t('i_left_2')] : [t('i_over_1'), h('b', { class: 'c-red' }, money(-after)), t('i_over_2')]));
  if (soon.length) parts.push(h('span', {}, t('i_soon_1'), h('b', {}, soon.length), one(soon.length, 'i_soon_2')));
  if (!parts.length && unknown.length) parts.push(h('span', {}, t('i_unknown_1'), h('b', {}, unknown.length), one(unknown.length, 'i_unknown_2')));
  if (!parts.length) parts.push(h('span', {}, t('i_all_good')));
  return h('div', { class: 'glass intel' }, icon('sparkle'), h('h3', {}, 'HomeFlow Intelligence'), h('div', { class: 'sub' }, t('intel_sub')),
    h('p', {}, parts.flatMap((p, i) => i ? [' ', p] : [p])));
}
function alertsSheet() {
  const rows = [
    ...S.inventory.filter(i => i.status === 'out').map(i => [i, t('out'), 'c-red']),
    ...expiringSoon().map(i => [i, `${t('expires')} ${shortDate(i.expires_on)}`, 'c-amber']),
    ...S.inventory.filter(i => i.status === 'low').map(i => [i, t('low'), 'c-amber'])
  ].map(([i, label, c]) => [D.productById(i.product_id), label, c]).filter(([p]) => p);
  sheet(t('alerts'), rows.length ? h('div', { class: 'glass list' }, rows.map(([p, label, c]) =>
    h('div', { class: 'row' }, catThumb(p.category), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), h('span', { class: 'row-sub ' + c }, label))))) :
    h('p', { class: 'muted' }, t('i_all_good')));
}
function row(ic, title, sub, onclick, trailing) {
  return h('button', { class: 'row', onclick }, h('span', { class: 'row-ic' }, ic), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, title), sub ? h('span', { class: 'row-sub' }, sub) : null), trailing || h('span', { class: 'chev' }, '›'));
}

// ================= Compras =================
function Shopping() {
  const active = S.items.filter(i => i.status !== 'skipped');
  const storesInList = [...new Set(active.map(i => i.store_id || D.productById(i.product_id)?.default_store_id))].filter(Boolean);
  const filtered = active.filter(i => ui.store === 'all' || (i.store_id || D.productById(i.product_id)?.default_store_id) === ui.store);
  const groups = new Map();
  for (const it of filtered) {
    const p = D.productById(it.product_id); if (!p) continue;
    const key = ui.store === 'all' ? (D.storeById(it.store_id || p.default_store_id)?.name || '—') : p.category;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([it, p]);
  }
  for (const arr of groups.values()) arr.sort((a, b) => (a[0].status === 'bought') - (b[0].status === 'bought') || a[1].sort_order - b[1].sort_order);
  return h('section', {},
    header(t('shopping'),
      h('button', { class: 'chip' + (ui.shopMode ? ' on' : ''), onclick: () => { ui.shopMode = !ui.shopMode; render(); } }, icon('cart'), t('shop_mode')),
      h('button', { class: 'icon-btn accent', 'aria-label': t('add_product'), onclick: () => addSheet() }, icon('plus'))),
    budgetCard(false),
    storesInList.length > 1 ? h('div', { class: 'chips scroll-x' },
      h('button', { class: 'chip' + (ui.store === 'all' ? ' on' : ''), onclick: () => { ui.store = 'all'; render(); } }, t('all_stores')),
      storesInList.map(id => h('button', { class: 'chip' + (ui.store === id ? ' on' : ''), onclick: () => { ui.store = id; render(); } }, D.storeById(id)?.name || '—'))) : null,
    !filtered.length ? h('div', { class: 'glass pad' }, h('p', { class: 'muted' }, t('list_empty'))) :
      [...groups.entries()].map(([g, arr]) => h('div', { class: 'group' },
        h('div', { class: 'group-title' }, h('span', {}, g), h('span', { class: 'muted' }, money(arr.filter(([i]) => i.status !== 'bought').reduce((a, [i]) => a + D.itemEstimate(i), 0)))),
        h('div', { class: 'glass list' }, arr.map(([it, p]) => itemRow(it, p))))));
}

function itemRow(it, p) {
  const bought = it.status === 'bought';
  const est = D.itemEstimate(it);
  const claimer = it.claimed_by ? (it.claimed_by === S.user.id ? t('i_buy') : t('claimed')) : null;
  const check = h('button', { class: 'check' + (bought ? ' on' : ''), role: 'checkbox', 'aria-checked': bought, 'aria-label': p.name, onclick: e => { e.stopPropagation(); D.toggleBought(it); navigator.vibrate?.(15); } }, icon('check'));
  return h('div', { class: 'row item' + (bought ? ' done' : '') },
    check, catThumb(p.category),
    h('button', { class: 'row-main as-btn', onclick: () => itemSheet(it, p) },
      h('span', { class: 'row-title' }, p.name, Number(it.quantity) !== 1 ? h('span', { class: 'qty' }, ` ×${Number(it.quantity)}`) : null),
      h('span', { class: 'row-sub' }, [p.package_label, claimer, stockLabel(p.id)].filter(Boolean).join(' · '))),
    h('span', { class: 'price' + (est ? '' : ' muted') }, est ? money(est) : '—'));
}

function stockLabel(pid) { const st = D.invFor(pid)?.status; return st === 'out' ? t('out') : st === 'low' ? t('low') : null; }

function itemSheet(it, p) {
  const lp = D.latestPrice(p.id, it.store_id || p.default_store_id);
  const qty = h('input', { type: 'number', inputmode: 'decimal', min: '0.25', step: '0.25', value: Number(it.quantity), 'aria-label': t('quantity') });
  const price = h('input', { type: 'number', inputmode: 'decimal', min: '0', step: '0.01', value: lp ? Number(lp.price) : '', placeholder: '0.00', 'aria-label': t('shelf_price') });
  const store = h('select', { 'aria-label': t('store') }, S.stores.map(s => h('option', { value: s.id, selected: (it.store_id || p.default_store_id) === s.id }, s.name)));
  const s = sheet(p.name, [
    h('p', { class: 'muted small' }, productLine(p), lp ? ` · ${lp.source} ${lp.observed_on ? shortDate(lp.observed_on) : ''}` : ''),
    h('label', { class: 'field' }, h('span', {}, t('quantity')), qty),
    h('label', { class: 'field' }, h('span', {}, t('store')), store),
    h('label', { class: 'field' }, h('span', {}, t('shelf_price')), price),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn', onclick: () => { D.toggleClaim(it); s.close(); } }, it.claimed_by === S.user.id ? '✓ ' + t('i_buy') : t('i_buy')),
      h('button', { class: 'btn primary', onclick: async () => {
        const patch = {};
        if (Number(qty.value) > 0 && Number(qty.value) !== Number(it.quantity)) patch.quantity = Number(qty.value);
        if (store.value && store.value !== (it.store_id || p.default_store_id)) patch.store_id = store.value;
        if (Object.keys(patch).length) await D.updateItem(it, patch);
        if (price.value !== '' && (!lp || Number(price.value) !== Number(lp.price))) { await D.setShelfPrice(it, Number(price.value)); toast(t('price_saved')); }
        s.close();
      } }, t('save'))),
    h('button', { class: 'btn danger wide', onclick: () => { D.removeFromList(it); s.close(); } }, t('delete'))
  ]);
}

function addSheet(prefill = '') {
  const results = h('div', { class: 'glass list' });
  const q = h('input', { type: 'search', placeholder: t('search'), value: prefill, 'aria-label': t('search'), oninput: draw });
  function draw() {
    const term = norm(q.value);
    const inList = new Set(S.items.filter(i => i.status !== 'bought').map(i => i.product_id));
    const list = S.products.filter(p => !term || norm(p.name).includes(term) || norm(p.category).includes(term)).slice(0, 60);
    results.replaceChildren(
      ...list.map(p => h('button', { class: 'row', disabled: inList.has(p.id), onclick: async () => { await D.addToList(p.id, { planned: true }); toast(`${p.name} ${t('added_list')}`); draw(); } },
        catThumb(p.category), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), h('span', { class: 'row-sub' }, productLine(p))),
        inList.has(p.id) ? h('span', { class: 'ok' }, icon('check')) : h('span', { class: 'add' }, icon('plus')))),
      h('button', { class: 'row', onclick: () => { s.close(); newProductSheet({ name: q.value }); } },
        h('span', { class: 'row-ic' }, icon('plus')), h('span', { class: 'row-main' }, h('span', { class: 'row-title accent' }, t('new_product') + (q.value ? `: ${q.value}` : '')))));
  }
  draw();
  const s = sheet(t('add_product'), [q, results], { tall: true });
}
const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

function newProductSheet(pre = {}, { code, onSaved } = {}) {
  const f = {
    name: h('input', { value: pre.name || '', required: true, 'aria-label': t('name') }),
    package_label: h('input', { value: pre.package_label || '', placeholder: 'Ej: Caja 2 lb', 'aria-label': t('package') }),
    category: h('input', { value: pre.category || '', list: 'cats', placeholder: 'Frutas, Carnes, Limpieza…', 'aria-label': t('category') }),
    store_id: h('select', { 'aria-label': t('store') }, S.stores.map(s => h('option', { value: s.id }, s.name))),
    price: h('input', { type: 'number', inputmode: 'decimal', step: '0.01', min: '0', placeholder: '0.00', 'aria-label': t('price') }),
    storage_location: h('select', { 'aria-label': 'Ubicación' }, LOCS.map(l => h('option', { value: l }, t(l === 'kitchen' ? 'kitchen_loc' : l)))),
    tax_category: h('select', {}, h('option', { value: 'food' }, 'Comida (3.5%)'), h('option', { value: 'general' }, 'General (9.75%)'))
  };
  const cats = h('datalist', { id: 'cats' }, [...new Set(S.products.map(p => p.category))].map(c => h('option', { value: c })));
  const s = sheet(t('new_product'), [
    code ? h('p', { class: 'muted small' }, `Código: ${code}`) : null,
    field(t('name'), f.name), field(t('package'), f.package_label), field(t('category'), f.category), cats,
    field(t('store'), f.store_id), field(t('price'), f.price), field('Ubicación', f.storage_location), field('Impuesto', f.tax_category),
    h('button', { class: 'btn primary wide', onclick: async () => {
      if (!f.name.value.trim()) return f.name.focus();
      const v = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
      v.budget_category = v.tax_category === 'food' ? 'food' : (v.storage_location === 'cleaning' ? 'cleaning' : 'home');
      const p = await D.createProduct(v);
      if (code) await D.linkBarcode(p.id, code);
      await D.addToList(p.id, { source: code ? 'scan' : 'manual', planned: !code });
      toast(`${p.name} ${t('added_list')}`); s.close(); onSaved?.(p);
    } }, t('save'))
  ], { tall: true });
}
const field = (label, el) => h('label', { class: 'field' }, h('span', {}, label), el);

// ================= Cocina =================
function Kitchen() {
  const term = norm(ui.kq);
  const rows = S.products
    .map(p => [p, D.invFor(p.id)])
    .filter(([p, inv]) => (ui.kloc === 'all' || (inv?.location || p.storage_location) === ui.kloc) && (!term || norm(p.name).includes(term)));
  const byLoc = new Map();
  for (const [p, inv] of rows) {
    const loc = inv?.location || p.storage_location || 'other';
    if (!byLoc.has(loc)) byLoc.set(loc, []);
    byLoc.get(loc).push([p, inv]);
  }
  const search = h('input', { type: 'search', placeholder: t('search'), value: ui.kq, 'aria-label': t('search'), oninput: e => { ui.kq = e.target.value; clearTimeout(Kitchen._t); Kitchen._t = setTimeout(() => { render(); const el = view.querySelector('input[type=search]'); el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }, 250); } });
  return h('section', {},
    header(t('kitchen'), h('button', { class: 'chip accent-chip', onclick: () => scanFlow() }, icon('scan'), t('out'))),
    search,
    h('div', { class: 'chips scroll-x' },
      h('button', { class: 'chip' + (ui.kloc === 'all' ? ' on' : ''), onclick: () => { ui.kloc = 'all'; render(); } }, t('all_stores')),
      LOCS.map(l => h('button', { class: 'chip' + (ui.kloc === l ? ' on' : ''), onclick: () => { ui.kloc = l; render(); } }, t(l === 'kitchen' ? 'kitchen_loc' : l)))),
    LOCS.filter(l => byLoc.has(l)).map(l => h('div', { class: 'group' },
      h('div', { class: 'group-title' }, h('span', {}, t(l === 'kitchen' ? 'kitchen_loc' : l))),
      h('div', { class: 'glass list' }, byLoc.get(l).map(([p, inv]) => stockRow(p, inv))))));
}

function stockRow(p, inv) {
  const st = inv?.status || 'unknown';
  const seg = (val, label) => h('button', { class: 'seg-btn ' + val + (st === val ? ' on' : ''), 'aria-pressed': st === val, onclick: () => { D.setStock(p.id, val); if (val !== 'available') toast(`${p.name} ${t('added_list')}`); } }, label);
  return h('div', { class: 'row stock st-' + st },
    catThumb(p.category),
    h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), h('span', { class: 'row-sub' }, st === 'unknown' ? t('unknown') : p.package_label || '')),
    h('div', { class: 'seg', role: 'group', 'aria-label': p.name }, seg('available', t('have')), seg('low', t('low')), seg('out', t('out'))));
}

// ================= Escáner "Se acabó" =================
async function scanFlow() {
  const code = await scanBarcode();
  if (!code) return;
  const p = await D.ranOutByCode(code);
  if (p) { toast(`✓ ${p.name} ${t('added_list')}`, 2800); return; }
  // Código desconocido: lo buscamos en Open Food Facts y se enlaza a un producto
  const info = await lookupFoodFacts(code);
  const results = h('div', { class: 'glass list' });
  const q = h('input', { type: 'search', placeholder: t('search'), value: '', 'aria-label': t('search'), oninput: draw });
  function draw() {
    const term = norm(q.value);
    results.replaceChildren(...S.products.filter(p => !term || norm(p.name).includes(term)).slice(0, 40).map(p =>
      h('button', { class: 'row', onclick: async () => { await D.linkBarcode(p.id, code); await D.setStock(p.id, 'out'); toast(`✓ ${p.name} ${t('added_list')}`); s.close(); } },
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name), h('span', { class: 'row-sub' }, productLine(p))), h('span', { class: 'add' }, t('link_to')))));
  }
  draw();
  const s = sheet(t('unknown_code'), [
    h('div', { class: 'glass pad' },
      h('div', { class: 'eyebrow' }, code),
      h('div', { class: 'row-title' }, info ? `${info.name}${info.brand ? ' · ' + info.brand : ''}` : '—'),
      info?.quantity ? h('div', { class: 'muted small' }, info.quantity) : null),
    h('button', { class: 'btn primary wide', onclick: () => { s.close(); newProductSheet({ name: info?.name || '', package_label: info?.quantity || '' }, { code }); } }, t('create_from_code')),
    h('div', { class: 'eyebrow', style: { marginTop: '14px' } }, t('link_code')),
    q, results
  ], { tall: true });
}

// ================= Presupuesto =================
function Budget() {
  if (!S.period) return h('section', {}, header(t('budget')));
  const s = D.summary();
  return h('section', {},
    header(t('budget')),
    weeklyBudget(),
    h('div', { class: 'stats' },
      h('div', { class: 'glass stat' }, h('b', {}, money(s.confirmed)), h('span', {}, t('confirmed'))),
      h('div', { class: 'glass stat' }, h('b', {}, money(s.estimated)), h('span', {}, t('estimated'))),
      h('div', { class: 'glass stat' }, h('b', {}, money(s.listTotal)), h('span', {}, t('planned')))),
    h('div', { class: 'group' },
      h('div', { class: 'group-title' }, h('span', {}, t('expenses'))),
      h('div', { class: 'glass list' }, S.expenses.length ? S.expenses.filter(e => !e.superseded_by).map(e =>
        h('div', { class: 'row' },
          h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, e.description),
            h('span', { class: 'row-sub' }, [D.storeById(e.store_id)?.name, e.kind === 'estimated' ? t('estimated') : t('confirmed'), e.exclude_from_household ? 'Negocio' : null].filter(Boolean).join(' · '))),
          h('span', { class: 'price' }, money(e.amount ?? Math.round(e.quantity * e.unit_price * (1 + e.tax_rate_pct / 100) * 100) / 100))))
        : h('p', { class: 'muted pad' }, t('no_expenses')))),
    D.isOwner() ? h('button', { class: 'btn wide', onclick: async () => {
      if (!(await confirmSheet(t('close_week'), t('close_week_q'), t('close_week'), t('cancel')))) return;
      try { await D.closeWeek(); toast(t('closed_ok')); } catch (e) { toast(e.message, 3500); }
    } }, t('close_week')) : null);
}

// ================= Más =================
function More() {
  const mem = h('div', { class: 'glass list' }, h('p', { class: 'muted pad small' }, t('loading')));
  D.membersList().then(list => mem.replaceChildren(...list.map(m => h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('user')), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, m.display_name || '—'), h('span', { class: 'row-sub' }, t(m.role)))))));
  return h('section', {},
    header(t('more')),
    h('div', { class: 'glass list' },
      row(icon('user'), S.member?.display_name || S.user.email, `${S.user.email} · ${t(S.member?.role || 'member')}`, null, h('span')),
      h('div', { class: 'row' }, h('span', { class: 'row-ic' }, icon('globe')), h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, t('language'))),
        h('div', { class: 'seg' }, ['es', 'en'].map(l => h('button', { class: 'seg-btn' + (getLang() === l ? ' on' : ''), onclick: async () => { setLang(l); render(); await D.setMyLanguage(l); } }, l.toUpperCase()))))),
    h('div', { class: 'group' }, h('div', { class: 'group-title' }, h('span', {}, `${t('household')} · ${S.household.name}`)), mem),
    h('div', { class: 'glass list' },
      row(icon('play'), t('replay_intro'), null, () => playIntro(true)),
      row(icon('out'), t('sign_out'), null, () => D.signOut())),
    h('div', { class: 'glass credits' },
      h('img', { src: 'assets/hf-mark.png', alt: '' }),
      h('div', {}, h('div', { class: 'eyebrow' }, t('credits')), h('div', { class: 'cr-line' }, 'Designed by ', h('b', {}, 'Juan'), ' with help from ', h('b', { class: 'vamp' }, 'Vampiren')), h('div', { class: 'muted small' }, `HomeFlow ${APP_VERSION} · TECHNO AREA`))),
    powered());
}

boot();
