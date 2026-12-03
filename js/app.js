// HomeFlow · app principal: intro, sesión, pestañas y pantallas.
import { t, setLang, getLang, money, shortDate } from './i18n.js';
import { h, icon, sheet, closeSheets, toast, confirmSheet, catThumb } from './ui.js';
import { APP_VERSION } from './config.js';
import * as D from './store.js';
import { S } from './store.js';
import { scanBarcode } from './scanner.js';
import { menuPlanner, recipeText, todayMeals } from './meals.js';
import { labelNutrition, localDate, METRICS, productNutrition } from '../supabase/functions/homeflow-intelligence/planner.js';

const view = document.getElementById('view');
const tabs = document.getElementById('tabs');
const TABS = [['home', 'home'], ['shopping', 'cart'], ['kitchen', 'chef'], ['budget', 'wallet'], ['more', 'more']];
const LOCS = ['fridge', 'freezer', 'pantry', 'kitchen', 'cleaning', 'other'];
const ui = { tab: (location.hash.slice(1) || 'home'), shopMode: false, store: 'all', kq: '', kloc: 'all', habitual: false };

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
  const user = await D.initAuth(onAuthChange);
  await D.loadSnapshot();
  await intro;
  if (!user) return renderLogin();
  startData();
}

async function onAuthChange() {
  D.stopRealtime();
  closeSheets();
  document.getElementById('recipe-print')?.remove();
  document.body.classList.remove('printing-recipe');
  if (!S.user) return renderLogin();
  await D.loadSnapshot();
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
      h('div', {}, h('div', { class: 'muted small' }, neg ? t('over') : t('left')), h('div', { class: big ? 'big-num' : 'mid-num' }, money(s.remaining))),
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
  if (!S.period) return h('section', {}, head,
    h('button', { class: 'btn wide', onclick: () => menuPlanner() }, t('meal_planner')), powered());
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
    menuCard('meal', 'bg-orange', 'breakfast'),
    menuCard('lunch', 'bg-blue', 'work_lunch'),
    menuCard('lunch', 'bg-pink', 'school_lunch'),
    menuCard('meal', 'bg-orange', 'family_dinner'),
    h('div', { class: 'tiles' },
      tile('fridge', 'c-green', t('smart_pantry'), unknown.length ? `${unknown.length} ${t('to_review')}` : t('review_inventory'), () => { location.hash = 'kitchen'; }),
      tile('scan', 'c-purple', t('scan_out'), t('scan_out_sub'), () => scanFlow({ emptyPackage: true })),
      tile('cart', 'c-blue', t('shop_mode'), needed.length ? `${needed.length} ${t('pending_items')}` : t('go_shopping'), () => { ui.shopMode = true; location.hash = 'shopping'; }),
      tile('calendar', 'c-purple', t('meal_planner'), t('plan_week'), () => menuPlanner(7)),
      tile('receipt', 'c-blue', t('scan_receipt'), t('update_purchases'), () => soonSheet(t('scan_receipt'), t('scan_receipt_soon'))),
      tile('clock', 'c-amber', t('rescue_food'), soon.length ? `${soon.length} ${t('expiring')}` : t('use_before'), () => alertsSheet(), soon.length ? ['bg-orange', soon.length] : null)),
    powered());
}
function menuCard(ic, bg, scope) {
  const saved = todayMeals(scope);
  return h('button', { class: 'feat', onclick: () => menuPlanner(1, undefined, scope) },
    h('span', { class: 'thumb ' + bg }, icon(ic)),
    h('div', {}, h('div', { class: 'k' }, t(scope)),
      h('div', { class: 'n' }, saved.length ? saved.map(m => recipeText(m.recipe.title)).join(' · ') : t('not_planned')),
      h('div', { class: 'ok' }, saved.length ? t('meal_planner') : t('tap_to_plan'))));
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
    h('div', { class: 'amt' }, h('b', {}, money(s.remaining)), h('span', {}, neg ? t('over_budget') : t('remaining'))),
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
  const after = s.afterList;
  const parts = [];
  const one = (n, k) => t(n === 1 && t(k + 's') !== k + 's' ? k + 's' : k);
  if (out.length) parts.push(h('span', {}, one(out.length, 'i_out_1'), h('b', {}, out.length), one(out.length, 'i_out_2')));
  if (needed.length) parts.push(h('span', {}, t('i_list_1'), h('b', {}, money(s.listTotal)), after >= 0 ? [t('i_left_1'), h('b', {}, money(after)), t('i_left_2')] : [t('i_over_1'), h('b', { class: 'c-red' }, money(after)), t('i_over_2')]));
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
    h('div', { class: 'feature-actions' },
      h('button', { class: 'btn', onclick: () => scanFlow() }, icon('scan'), t('scan_product')),
      h('button', { class: 'btn', onclick: () => nutritionCatalog() }, t('nutrition_catalog'))),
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
  const check = h('button', { class: 'check' + (bought ? ' on' : ''), role: 'checkbox', 'aria-checked': String(bought), 'aria-label': p.name, onclick: e => { e.stopPropagation(); D.toggleBought(it); navigator.vibrate?.(15); } }, icon('check'));
  return h('div', { class: 'row item' + (bought ? ' done' : '') },
    check, productThumb(p),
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
    h('button', { class: 'btn wide', onclick: () => { s.close(); productNutritionSheet(p); } }, t('product_nutrition')),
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
    const inList = new Set(S.items.filter(i => !['bought', 'skipped'].includes(i.status)).map(i => i.product_id));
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

function newProductSheet(pre = {}, { code, facts, emptyPackage = false } = {}) {
  const f = {
    name: h('input', { value: pre.name || '', required: true, maxlength: 150, 'aria-label': t('name') }),
    brand: h('input', { value: facts?.brand || '', maxlength: 150, 'aria-label': t('brand_label') }),
    package_label: h('input', { value: pre.package_label || '', 'aria-label': t('package') }),
    category: h('input', { value: pre.category || '', list: 'cats', 'aria-label': t('category') }),
    store_id: h('select', { 'aria-label': t('store') }, S.stores.map(s => h('option', { value: s.id }, s.name)), h('option', { value: '' }, '—')),
    price: h('input', { type: 'number', inputmode: 'decimal', step: '0.01', min: '0', placeholder: '0.00', 'aria-label': t('price') }),
    storage_location: h('select', { 'aria-label': t('location_label') }, LOCS.map(l =>
      h('option', { value: l, selected: l === 'pantry' }, t(l === 'kitchen' ? 'kitchen_loc' : l)))),
    tax_category: h('select', {}, h('option', { value: 'food' }, t('tax_food')), h('option', { value: 'general' }, t('tax_general')))
  };
  const cats = h('datalist', { id: 'cats' }, [...new Set(S.products.map(p => p.category))].map(c => h('option', { value: c })));
  const habitual = h('input', { type: 'checkbox' });
  const add = h('input', { type: 'checkbox', checked: !!S.period, disabled: !S.period });
  const nutrition = nutritionLabelFields();
  const save = h('button', { class: 'btn primary wide', onclick: async () => {
    if (!f.name.value.trim()) return f.name.focus();
    if (!f.price.reportValidity()) return;
    if (f.price.value && !f.store_id.value) return f.store_id.focus();
    const label = nutrition.read();
    if (label === undefined) return;
    save.disabled = true;
    try {
      const v = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
      v.budget_category = v.tax_category === 'food' ? 'food' : (v.storage_location === 'cleaning' ? 'cleaning' : 'home');
      const p = await D.createProduct({ ...v, code, facts, nutrition_label: label, is_staple: habitual.checked });
      if (emptyPackage) await markScannedOut(p);
      else if (add.checked) await D.addToList(p.id, { source: code ? 'scan' : 'manual', planned: !code });
      s.close();
      if (code) scannedProductSheet(p);
      toast(t('saved'));
    } catch { toast(t('error')); }
    finally { save.disabled = false; }
  } }, code ? t('confirm_product') : t('save'));
  const s = sheet(t('new_product'), [
    code ? h('p', { class: 'muted small' }, `${t('barcode')} · ${code}`) : null,
    code ? productEvidence(facts) : null,
    field(t('name'), f.name), field(t('brand_label'), f.brand), field(t('package'), f.package_label), field(t('category'), f.category), cats,
    field(t('store'), f.store_id), field(t('price'), f.price), field(t('location_label'), f.storage_location), field(t('tax_label'), f.tax_category),
    h('details', { class: 'label-editor', open: !!code && !productNutrition({ open_food_facts: facts }) },
      h('summary', {}, t('package_label_fields')), nutrition.content),
    code ? h('label', { class: 'check-field' }, habitual, t('habitual')) : null,
    emptyPackage ? null : h('label', { class: 'check-field' }, add, t('add_now')), save
  ], { tall: true });
}
const field = (label, el) => h('label', { class: 'field' }, h('span', {}, label), el);

// ================= Cocina =================
function Kitchen() {
  const term = norm(ui.kq);
  const rows = S.products
    .map(p => [p, D.invFor(p.id)])
    .filter(([p, inv]) => (!ui.habitual || p.is_staple) && (ui.kloc === 'all' || (inv?.location || p.storage_location) === ui.kloc) && (!term || norm(p.name).includes(term)));
  const byLoc = new Map();
  for (const [p, inv] of rows) {
    const loc = inv?.location || p.storage_location || 'other';
    if (!byLoc.has(loc)) byLoc.set(loc, []);
    byLoc.get(loc).push([p, inv]);
  }
  const search = h('input', { type: 'search', placeholder: t('search'), value: ui.kq, 'aria-label': t('search'), oninput: e => { ui.kq = e.target.value; clearTimeout(Kitchen._t); Kitchen._t = setTimeout(() => { render(); view.querySelector('input[type=search]')?.focus(); }, 250); } });
  return h('section', {},
    header(t('kitchen'), h('button', { class: 'chip accent-chip', onclick: () => scanFlow({ emptyPackage: true }) }, icon('scan'), t('out'))),
    h('div', { class: 'feature-actions' },
      h('button', { class: 'btn', onclick: () => menuPlanner() }, t('meal_planner')),
      h('button', { class: 'btn', onclick: () => nutritionCatalog() }, t('nutrition_catalog'))),
    search,
    h('div', { class: 'chips scroll-x' },
      h('button', { class: 'chip' + (ui.habitual ? ' on' : ''), 'aria-pressed': String(ui.habitual),
        onclick: () => { ui.habitual = !ui.habitual; render(); } }, t(ui.habitual ? 'habitual_products' : 'all_products')),

      h('button', { class: 'chip' + (ui.kloc === 'all' ? ' on' : ''), onclick: () => { ui.kloc = 'all'; render(); } }, t('all_stores')),
      LOCS.map(l => h('button', { class: 'chip' + (ui.kloc === l ? ' on' : ''), onclick: () => { ui.kloc = l; render(); } }, t(l === 'kitchen' ? 'kitchen_loc' : l)))),
    LOCS.filter(l => byLoc.has(l)).map(l => h('div', { class: 'group' },
      h('div', { class: 'group-title' }, h('span', {}, t(l === 'kitchen' ? 'kitchen_loc' : l))),
      h('div', { class: 'glass list' }, byLoc.get(l).map(([p, inv]) => stockRow(p, inv))))));
}

function stockRow(p, inv) {
  const st = inv?.status || 'unknown';
  const seg = (val, label) => h('button', { class: 'seg-btn ' + val + (st === val ? ' on' : ''),
    'aria-pressed': String(st === val), onclick: () => {
      D.setStock(p.id, val);
      if (val !== 'available' && S.period) toast(`${p.name} ${t('added_list')}`);
    } }, label);
  const qty = inv?.quantity_known && inv.quantity != null && inv.unit
    ? `${Number(inv.quantity)} ${t('unit_' + inv.unit)}` : t('amount_unknown');
  return h('div', { class: 'row stock st-' + st },
    productThumb(p),
    h('button', { class: 'row-main as-btn', onclick: () => stockQuantitySheet(p), 'aria-label': `${p.name} · ${t('edit_stock')}` },
      h('span', { class: 'row-title' }, p.name), h('span', { class: 'row-sub' }, qty)),
    h('div', { class: 'seg', role: 'group', 'aria-label': p.name }, seg('available', t('have')), seg('low', t('low')), seg('out', t('out'))));
}

function stockQuantitySheet(product) {
  const isFood = product.budget_category === 'food' || (product.budget_category === 'stock_up' && product.tax_category === 'food');
  const locations = () => S.inventory.filter(row => row.product_id === product.id);
  const choices = locations().map(row => row.location);
  const location = h('select', { 'aria-label': t('location_label') }, (choices.length ? choices : [product.storage_location || 'pantry'])
    .map(value => h('option', { value }, t(value === 'kitchen' ? 'kitchen_loc' : value))));
  const qty = h('input', { type: 'number', inputmode: 'decimal', min: '0', max: '999999999', step: '0.001' });
  const unit = h('select', { 'aria-label': t('measure_unit') }, ['g', 'kg', 'oz', 'lb', 'ml', 'l', 'fl_oz', 'gal', 'unit', 'pack'].map(value =>
    h('option', { value }, t('unit_' + value))));
  const selected = () => locations().find(row => row.location === location.value);
  const usable = (row, date) => !row?.expires_on || row.expires_on >= date;
  const canCook = date => locations().some(row => ['available', 'low', 'expiring'].includes(row.status)
    && usable(row, date) && (!row.quantity_known || Number(row.quantity) > 0));
  let saving = false;

  function showQuantity() {
    const row = selected();
    qty.value = row?.quantity_known && row.quantity != null ? row.quantity : '';
    unit.value = row?.unit || product.package_unit || 'g';
  }

  function showActions() {
    const today = localDate();
    const haveFood = canCook(today);
    stockAction.hidden = !isFood || (!haveFood && !usable(selected(), today));
    stockAction.textContent = t(haveFood ? 'cook_with_product' : 'confirm_on_hand');
    stockAction.disabled = saving;
    save.disabled = saving;
    location.disabled = saving;
  }

  async function saveQuantity(confirmAvailable = false) {
    if (saving || !qty.reportValidity()) return;
    saving = true;
    showActions();
    try {
      const amount = qty.value === '' || (confirmAvailable && qty.valueAsNumber === 0) ? null : qty.valueAsNumber;
      await D.setInventoryQuantity(product, selected(), amount, unit.value, { confirmAvailable });
      if (confirmAvailable || (isFood && amount > 0)) showQuantity();
      else s.close();
      toast(t('saved'));
    } catch { toast(t('error')); }
    finally { saving = false; showActions(); }
  }

  const stockAction = h('button', { class: 'btn primary wide', onclick: () => {
    const today = localDate();
    if (canCook(today)) {
      s.close();
      menuPlanner(1, 3, 'family_dinner', product);
    } else if (usable(selected(), today)) {
      void saveQuantity(true);
    }
  } });
  const save = h('button', { class: isFood ? 'btn wide' : 'btn primary wide', onclick: () => saveQuantity() }, t('save'));
  const habitual = h('button', { class: 'btn wide', onclick: async () => {
    const current = D.productById(product.id);
    try {
      await D.setHabitual(product.id, !current.is_staple);
      habitual.textContent = t(D.productById(product.id).is_staple ? 'unset_habitual' : 'set_habitual');
    } catch { toast(t('error')); }
  } }, t(product.is_staple ? 'unset_habitual' : 'set_habitual'));
  const unsubscribe = D.subscribe(showActions);
  const s = sheet(product.name, [isFood ? stockAction : null, field(t('location_label'), location), field(t('amount_optional'), qty),
    field(t('measure_unit'), unit), save,
    h('button', { class: 'btn wide', onclick: () => { s.close(); productNutritionSheet(product); } }, t('product_nutrition')), habitual],
    { onClose: unsubscribe });
  location.addEventListener('change', () => { showQuantity(); showActions(); });
  showQuantity();
  showActions();
}

function offImage(facts, className, fallback) {
  if (!/^https:\/\/images\.openfoodfacts\.org\//.test(facts?.image || '')) return fallback;
  return h('img', { class: className, src: facts.image, alt: facts.name || '',
    referrerpolicy: 'no-referrer', onerror: event => event.currentTarget.replaceWith(fallback) });
}

function productThumb(product) {
  return offImage(product.open_food_facts, 'thumb product-thumb', catThumb(product.category));
}

function productNutritionDetails(product) {
  const info = productNutrition(product);
  const heading = !info ? t('nutrition_missing') : info.basis === 'serving' ? t('label_per_serving')
    : `${t('label_per_amount')} · ${info.amount} ${t('unit_' + info.basis)}`;
  const source = info?.source;
  return h('section', { class: 'product-evidence' },
    h('p', { class: 'muted small' }, heading),
    h('dl', { class: 'nutrition-grid' }, METRICS.map(metric => {
      const value = info?.values[metric];
      return h('div', {}, h('dt', {}, t(metric)), h('dd', {},
        value == null ? '—' : `${new Intl.NumberFormat(getLang(), { maximumFractionDigits: 3 }).format(value)} ${metric === 'kcal' ? 'kcal' : 'g'}`));
    })),
    source?.type === 'label' ? h('p', { class: 'muted small' }, t('manual_food_label'),
      info.basis === 'serving' ? h('small', { class: 'recipe-need' }, t('label_serving_note')) : null) : null,
    source?.type === 'usda' ? h('a', { href: 'https://fdc.nal.usda.gov/food-details/' + source.id + '/nutrients',
      target: '_blank', rel: 'noopener noreferrer', class: 'small' }, 'USDA · ' + source.description) : null);
}

function productEvidence(facts, product = { open_food_facts: facts }) {
  const image = offImage(facts, 'product-photo', h('p', { class: 'muted small' }, t('photo_missing')));
  return h('div', { class: 'product-evidence' }, image,
    productNutritionDetails(product),
    /^\d{6,14}$/.test(facts?.code || '') ? h('a', { href: `https://world.openfoodfacts.org/product/${facts.code}`,
      target: '_blank', rel: 'noopener noreferrer', class: 'small' }, t('off_attribution')) : null);
}

function nutritionCatalog(prefill = '') {
  const list = h('div', { class: 'glass list' });
  const search = h('input', { type: 'search', value: prefill, placeholder: t('search'), 'aria-label': t('search'), oninput: draw });
  function draw() {
    const query = norm(search.value);
    const products = S.products.filter(product => norm([product.name, product.brand, product.category].filter(Boolean).join(' ')).includes(query))
      .sort((a, b) => a.name.localeCompare(b.name, getLang()));
    list.replaceChildren(...(products.length ? products.map(product =>
      h('button', { class: 'row', onclick: () => {
        s.close();
        productNutritionSheet(product, () => nutritionCatalog(search.value));
      } }, productThumb(product), h('span', { class: 'row-main' },
        h('span', { class: 'row-title' }, product.name),
        h('span', { class: 'row-sub' }, [product.brand, product.package_label].filter(Boolean).join(' · ')))))
      : [h('p', { class: 'muted small pad' }, t('not_found'))]));
  }
  draw();
  const s = sheet(t('nutrition_catalog'), [search, list], { tall: true });
}

function productNutritionSheet(product, back) {
  const current = D.productById(product.id);
  if (!current) return;
  const s = sheet(t('product_nutrition'), [
    h('h3', {}, current.name),
    productEvidence(current.open_food_facts, current),
    h('button', { class: 'btn primary wide', onclick: () => { s.close(); editNutritionLabel(current, back); } }, t('edit_label')),
    back ? h('button', { class: 'btn wide', onclick: () => { s.close(); back(); } }, t('nutrition_catalog')) : null
  ], { tall: true });
}

function nutritionLabelFields(prior) {
  const basis = h('select', { 'aria-label': t('measure_unit') }, ['g', 'ml', 'serving'].map(value =>
    h('option', { value, selected: value === (prior?.basis || 'g') }, t(value === 'serving' ? 'label_serving' : 'unit_' + value))));
  const amount = h('input', { type: 'number', inputmode: 'decimal', min: '0.001', max: '10000', step: 'any',
    required: true, value: prior?.amount || 100 });
  const amountField = field(t('label_amount'), amount);
  function showAmount() {
    amountField.hidden = amount.disabled = basis.value === 'serving';
  }
  basis.addEventListener('change', showAmount);
  showAmount();
  const fields = Object.fromEntries(METRICS.map(metric => [metric, h('input', { type: 'number',
    inputmode: 'decimal', min: '0', step: 'any', value: prior?.nutrients?.[metric] ?? '' })]));
  const status = h('p', { role: 'status', class: 'muted small', hidden: true });
  function read({ required = false } = {}) {
    status.hidden = true;
    if (!Object.values(fields).every(input => input.reportValidity())) return undefined;
    const nutrients = Object.fromEntries(METRICS.map(metric => [metric,
      fields[metric].value === '' ? null : fields[metric].valueAsNumber]));
    if (!required && Object.values(nutrients).every(value => value === null)) return null;
    if (!amount.reportValidity()) return undefined;
    const data = { basis: basis.value, amount: basis.value === 'serving' ? null : amount.valueAsNumber, nutrients };
    const checked = labelNutrition(data);
    if (!checked || METRICS.some(metric => nutrients[metric] !== null && checked.values[metric] === null)) {
      status.textContent = t('label_invalid');
      status.hidden = false;
      return undefined;
    }
    return data;
  }
  return {
    read,
    content: [h('p', { class: 'muted small' }, t('label_hint')), field(t('measure_unit'), basis), amountField,
      ...METRICS.map(metric => field(metric === 'kcal' ? t('label_calories') : `${t(metric)} (g)`, fields[metric])), status]
  };
}

function editNutritionLabel(product, back) {
  const scope = S.household?.id;
  const editor = nutritionLabelFields(product.nutrition_label);
  async function persist(label) {
    if (scope !== S.household?.id) return;
    save.disabled = true;
    try {
      await D.saveNutritionLabel(product.id, label);
      s.close(); productNutritionSheet(product, back); toast(t('saved'));
    } catch { toast(t('error')); save.disabled = false; }
  }
  const save = h('button', { class: 'btn primary wide', onclick: () => {
    const label = editor.read({ required: true });
    if (label !== undefined) persist(label);
  } }, t('save'));
  const s = sheet(t('edit_label'), [
    editor.content, save,
    product.nutrition_label ? h('button', { class: 'btn wide', onclick: () => persist(null) }, t('label_remove')) : null
  ], { tall: true });
}

async function markScannedOut(product) {
  await D.setStock(product.id, 'out');
  const item = S.items.find(i => i.product_id === product.id && i.status === 'needed');
  if (item && item.source !== 'scan') await D.updateItem(item, { source: 'scan' });
}

function scannedProductSheet(product, lookupCode) {
  const user = S.user?.id;
  const household = S.household?.id;
  let active = true;
  const actions = h('div', { class: 'product-actions' });
  const evidence = h('div', {}, productEvidence(product.open_food_facts, product));
  const shouldLookUp = lookupCode && S.online && !product.open_food_facts;
  const lookupStatus = h('p', { class: 'muted small', role: 'status', hidden: !shouldLookUp }, t('looking_up_label'));
  function draw() {
    const p = D.productById(product.id) || product;
    const item = S.items.find(i => i.product_id === p.id);
    const pending = item && ['needed', 'in_cart'].includes(item.status);
    const alreadyBought = item?.status === 'bought';
    const act = (label, action, primary = false) => h('button', { class: 'btn wide' + (primary ? ' primary' : ''), onclick: async event => {
      event.currentTarget.disabled = true;
      try { await action(); draw(); } catch { toast(t('error')); draw(); }
    } }, t(label));
    actions.replaceChildren(
      S.period && !alreadyBought ? act(pending ? 'remove_pending' : 'add_now',
        () => pending ? D.skipPendingItem(item) : D.addToList(p.id, { source: 'scan', planned: false }), !pending)
        : h('p', { class: 'muted small' }, t(alreadyBought ? 'bought' : 'no_open_week')),
      act(p.is_staple ? 'unset_habitual' : 'set_habitual', () => D.setHabitual(p.id, !p.is_staple)));
  }
  draw();
  const s = sheet(product.name, [h('p', { class: 'muted small' }, productLine(product)),
    evidence, lookupStatus, actions,
    h('button', { class: 'btn wide', onclick: () => { s.close(); productNutritionSheet(product); } }, t('product_nutrition'))
  ], { onClose: () => { active = false; } });
  if (shouldLookUp) {
    D.intelligence({ action: 'barcode', code: lookupCode, lang: getLang() }).then(async result => {
      if (!result.product || S.user?.id !== user || S.household?.id !== household) return;
      await D.saveOpenFoodFacts(product.id, result.product);
      const current = D.productById(product.id);
      if (current && active) evidence.replaceChildren(productEvidence(current.open_food_facts, current));
    }).catch(() => {}).finally(() => { lookupStatus.hidden = true; });
  }
}

let scanning = false;
async function scanFlow({ emptyPackage = false } = {}) {
  if (scanning) return;
  scanning = true;
  const user = S.user?.id;
  async function acceptKnown(product, lookupCode) {
    if (emptyPackage) {
      await markScannedOut(product);
      toast(S.period ? `✓ ${product.name} ${t('added_list')}` : t('saved'));
    }
    scannedProductSheet(product, lookupCode);
  }
  try {
    const code = await scanBarcode({ emptyPackage });
    if (!code || S.user?.id !== user) return;
    const product = D.productForCode(code);
    if (product) return await acceptKnown(product, code);

    let facts = null;
    let lookupMessage = t('offline');
    if (S.online) {
      toast(t('loading'));
      try {
        facts = (await D.intelligence({ action: 'barcode', code, lang: getLang() })).product;
        lookupMessage = t('catalog_not_found');
      } catch { lookupMessage = t('catalog_unavailable'); }
    }
    if (S.user?.id !== user) return;
    const updated = D.productForCode(code);
    if (updated) {
      if (facts) await D.saveOpenFoodFacts(updated.id, facts);
      return await acceptKnown(D.productById(updated.id) || updated);
    }
    const results = h('div', { class: 'glass list' });
    const search = h('input', { type: 'search', placeholder: t('search'), 'aria-label': t('search'), oninput: draw });
    function draw() {
      const term = norm(search.value);
      results.replaceChildren(...S.products.filter(p => !term || norm(p.name).includes(term)).slice(0, 40).map(p =>
        h('button', { class: 'row', onclick: async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            if (!await D.linkBarcode(p.id, code)) { toast(t('code_conflict')); return; }
            if (facts) await D.saveOpenFoodFacts(p.id, facts);
            s.close(); await acceptKnown(D.productById(p.id) || p);
          } catch { toast(t('error')); }
          finally { button.disabled = false; }
        } }, h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, p.name),
          h('span', { class: 'row-sub' }, productLine(p))), h('span', { class: 'add' }, t('link_to')))));
    }
    draw();
    const s = sheet(t('unknown_code'), [
      h('div', { class: 'glass pad' },
        h('div', { class: 'eyebrow' }, code),
        facts ? h('div', { class: 'row-title' }, [facts.name, facts.brand].filter(Boolean).join(' · ')) : h('p', {}, lookupMessage),
        facts?.label ? h('div', { class: 'muted small' }, facts.label) : null,
        facts ? productEvidence(facts) : null),
      h('button', { class: 'btn primary wide', onclick: () => {
        s.close(); newProductSheet({ name: facts?.name, package_label: facts?.label }, { code, facts, emptyPackage });
      } }, t('create_from_code')),
      h('div', { class: 'eyebrow' }, t('link_code')), search, results
    ], { tall: true });
  } catch { toast(t('error')); }
  finally { scanning = false; }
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
