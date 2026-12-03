// Datos de HomeFlow: Supabase (la verdad) + copia local en IndexedDB + cola offline con op_id.
// Cada cambio se aplica al instante en pantalla, se guarda en la cola y sube cuando hay internet.
// El op_id hace que la misma operación nunca se aplique dos veces aunque se reintente.
import { createClient } from '../vendor/supabase.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { daysFrom, localDate } from '../supabase/functions/homeflow-intelligence/planner.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'hf_auth' }
});

const uuid = () => crypto.randomUUID();
const today = localDate;

// ---------- IndexedDB mínimo ----------
const idb = (() => {
  let dbp;
  const open = () => dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('homeflow', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('outbox', { keyPath: 'op_id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode); const s = t.objectStore(store);
      const out = fn(s); t.oncomplete = () => res(out?.result ?? out); t.onerror = () => rej(t.error);
    });
  };
  return {
    get: k => tx('kv', 'readonly', s => s.get(k)),
    set: (k, v) => tx('kv', 'readwrite', s => s.put(v, k)),
    clear: () => Promise.all([tx('kv', 'readwrite', s => s.clear()), tx('outbox', 'readwrite', s => s.clear())]),
    outAll: () => tx('outbox', 'readonly', s => s.getAll()),
    outPut: ops => tx('outbox', 'readwrite', s => { for (const op of ops) s.put(op); }),
    outDel: id => tx('outbox', 'readwrite', s => s.delete(id))
  };
})();

// ---------- Estado ----------
export const S = {
  user: null, member: null, household: null,
  stores: [], taxes: [], products: [], barcodes: [], prices: [], inventory: [],
  period: null, items: [], expenses: [], meals: [],
  online: navigator.onLine, pending: 0, ready: false
};
const listeners = new Set();
export const subscribe = fn => (listeners.add(fn), () => listeners.delete(fn));
let emitQueued = false;
function emit() {
  if (emitQueued) return; emitQueued = true;
  queueMicrotask(() => { emitQueued = false; listeners.forEach(f => f(S)); });
}
const persist = () => idb.set('snapshot', {
  member: S.member, household: S.household, stores: S.stores, taxes: S.taxes, products: S.products,
  barcodes: S.barcodes, prices: S.prices, inventory: S.inventory, period: S.period, items: S.items, expenses: S.expenses, meals: S.meals
}).catch(() => {});

// ---------- Consultas de ayuda ----------
export const productById = id => S.products.find(p => p.id === id);
export const storeById = id => S.stores.find(s => s.id === id);
export const isOwner = () => S.member?.role === 'owner';
export function taxRate(product, storeId) {
  const cat = product?.tax_category || 'food';
  const rules = S.taxes.filter(r => r.tax_category === cat && (!r.valid_to || r.valid_to >= today()));
  const r = rules.find(x => x.store_id === storeId) || rules.find(x => !x.store_id);
  return r ? Number(r.rate_pct) : 0;
}
export function latestPrice(productId, storeId) {
  const ps = S.prices.filter(p => p.product_id === productId);
  const pick = arr => arr.sort((a, b) => (b.observed_on || '').localeCompare(a.observed_on || ''))[0];
  return pick(ps.filter(p => p.store_id === storeId)) || pick([...ps]) || null;
}
function itemQuote(item) {
  const p = productById(item.product_id);
  if (!p) return null;
  const store = item.store_id || p.default_store_id;
  const lp = latestPrice(p.id, store);
  if (!lp) return null;
  return Math.round(Number(item.quantity) * Number(lp.price) * (1 + taxRate(p, store) / 100) * 100) / 100;
}
export function itemEstimate(item) { return itemQuote(item) ?? 0; }
export function invFor(productId) { return S.inventory.find(i => i.product_id === productId); }
export function summary() {
  const budget = Number(S.period?.budget || 0);
  const live = S.expenses.filter(e => !e.exclude_from_household);
  const confirmed = sum(live.filter(e => e.kind === 'confirmed'));
  const estimated = sum(live.filter(e => e.kind === 'estimated' && !e.superseded_by));
  const pendingQuotes = S.items.filter(i => i.status === 'needed' || i.status === 'in_cart').map(itemQuote);
  const spendingCents = Math.round((confirmed + estimated) * 100);
  const remainingCents = Math.round(budget * 100) - spendingCents;
  const listCents = pendingQuotes.reduce((total, price) => total + Math.round((price ?? 0) * 100), 0);
  const listUnpriced = pendingQuotes.filter(price => price === null).length;
  return { budget, confirmed, estimated, spent: spendingCents / 100, remaining: remainingCents / 100,
    listTotal: listCents / 100, afterList: (remainingCents - listCents) / 100, listUnpriced };
}
const sum = arr => arr.reduce((a, e) => a + Number(e.amount ?? amountOf(e)), 0);
const amountOf = e => Math.round(Number(e.quantity) * Number(e.unit_price) * (1 + Number(e.tax_rate_pct) / 100) * 100) / 100;

// ---------- Carga ----------
export async function loadSnapshot() {
  const snap = await idb.get('snapshot').catch(() => null);
  if (snap?.member?.user_id && snap.member.user_id === S.user?.id) { Object.assign(S, snap); S.ready = !!S.household; }
  S.pending = (await idb.outAll().catch(() => [])).filter(belongsToCurrentUser).length;
  emit();
}

async function q(promise) { const { data, error } = await promise; if (error) throw error; return data; }

export async function refresh() {
  if (!S.user) return;
  const userId = S.user.id;
  const member = (await q(sb.from('household_members').select('*').eq('user_id', userId).order('created_at').limit(1)))[0];
  if (S.user?.id !== userId) return;
  if (!member) { S.meals = []; S.member = null; S.household = null; S.ready = true; emit(); return; }
  const hid = member.household_id;
  const [household, stores, taxes, products, barcodes, prices, inventory, period] = await Promise.all([
    q(sb.from('households').select('*').eq('id', hid).single()),
    q(sb.from('stores').select('*').eq('household_id', hid).eq('active', true).order('sort_order')),
    q(sb.from('tax_rules').select('*').eq('household_id', hid)),
    q(sb.from('products').select('*').eq('household_id', hid).is('deleted_at', null).order('sort_order')),
    q(sb.from('product_barcodes').select('id,product_id,code').eq('household_id', hid)),
    q(sb.from('v_latest_prices').select('*').eq('household_id', hid)),
    q(sb.from('inventory').select('*').eq('household_id', hid)),
    q(sb.from('budget_periods').select('*').eq('household_id', hid).eq('status', 'open').maybeSingle())
  ]);
  let items = [], expenses = [];
  if (period) {
    [items, expenses] = await Promise.all([
      q(sb.from('shopping_list_items').select('*').eq('period_id', period.id)),
      q(sb.from('expense_transactions').select('*').eq('period_id', period.id).order('created_at', { ascending: false }))
    ]);
  }
  if (S.user?.id !== userId) return;
  if (S.household?.id !== hid) S.meals = [];
  Object.assign(S, { member, household, stores, taxes, products, barcodes, prices, inventory, period, items, expenses, ready: true });
  // Las operaciones que todavía no han subido se vuelven a aplicar encima de lo que llegó del servidor
  for (const op of sortOps(await idb.outAll())) {
    if (belongsToCurrentUser(op)) applyLocal(op);
  }
  persist(); emit();
  refreshMeals().catch(() => {});
}

// A missing 002 migration must not prevent the existing views from loading.
export async function refreshMeals() {
  if (!S.household || !S.user) return;
  const scope = S.household.id;
  const user = S.user.id;
  const dates = daysFrom(today(), 7);
  const meals = await q(sb.from('hf_meals').select('*').eq('household_id', scope)
    .gte('meal_date', dates[0]).lte('meal_date', dates[6]));
  if (S.household?.id !== scope || S.user?.id !== user) return;
  S.meals = meals;
  persist(); emit();
}

export function approveMeal(meal) {
  return q(sb.rpc('hf_approve_meal', { p_household: hid(), p_date: meal.meal_date, p_slot: meal.slot, p_revision: meal.revision }));
}

export async function intelligence(body) {
  const { data, error } = await sb.functions.invoke('homeflow-intelligence', { body });
  if (error) {
    const detail = await error.context?.json?.().catch(() => null);
    throw new Error(detail?.error || 'service_unavailable');
  }
  return data;
}

// ---------- Sesión ----------
export async function initAuth(onChange) {
  const { data } = await sb.auth.getSession();
  S.user = data.session?.user || null;
  sb.auth.onAuthStateChange((_e, session) => {
    const was = S.user?.id; S.user = session?.user || null;
    if (was !== S.user?.id) {
      Object.assign(S, { member: null, household: null, stores: [], taxes: [], products: [], barcodes: [],
        prices: [], inventory: [], period: null, items: [], expenses: [], meals: [], ready: false, pending: 0 });
      queueMicrotask(onChange);
    }
  });
  return S.user;
}
export async function signIn(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error;
  await sb.rpc('accept_invites');
}
export async function signUp(email, password) {
  const { data, error } = await sb.auth.signUp({
    email, password, options: { emailRedirectTo: 'https://technoarea.github.io/homeflow/' }
  });
  if (error) throw error;
  if (data.session) await sb.rpc('accept_invites');
  return !!data.session;
}
export async function signOut() {
  await sb.auth.signOut(); await idb.clear();
  Object.assign(S, { user: null, member: null, household: null, stores: [], taxes: [], products: [], barcodes: [], prices: [], inventory: [], period: null, items: [], expenses: [], meals: [], ready: false, pending: 0 });
  emit();
}
export async function afterLogin() { try { await sb.rpc('accept_invites'); } catch {} }

// ---------- Cola offline ----------
// op = { op_id, table, type: insert|update|delete|upsert, row?, id?, patch?, onConflict? }
const COLL = { shopping_list_items: 'items', expense_transactions: 'expenses', inventory: 'inventory', products: 'products', product_barcodes: 'barcodes', price_observations: 'prices' };

const sortOps = ops => ops.sort((a, b) => a.at.localeCompare(b.at)
  || (a.rank || 0) - (b.rank || 0) || (a.batch || '').localeCompare(b.batch || '')
  || (a.position || 0) - (b.position || 0));
const belongsToCurrentUser = op => !op.owner || (op.owner === S.user?.id && op.household === S.household?.id);

function applyLocal(op) {
  if (op.type === 'scan_product') {
    for (const [table, row] of Object.entries(op.rows)) {
      if (row) applyLocal({ table, type: 'insert', row });
    }
    return;
  }
  const key = COLL[op.table]; if (!key) return;
  const arr = S[key];
  if (op.type === 'insert' || op.type === 'upsert') {
    const i = arr.findIndex(r => r.id === op.row.id);
    if (i >= 0) arr[i] = { ...arr[i], ...op.row }; else arr.unshift({ ...op.row });
  } else if (op.type === 'update') {
    const r = arr.find(x => x.id === op.id); if (r) Object.assign(r, op.patch);
  } else if (op.type === 'delete') {
    S[key] = arr.filter(r => r.id !== op.id);
  }
}

let lastEnqueued = 0;
let lastRank = 0;
async function enqueue(...ops) {
  const time = Date.now();
  lastRank = time === lastEnqueued ? lastRank + 1 : 0;
  lastEnqueued = time;
  const at = new Date(time).toISOString();
  const batch = uuid();
  ops.forEach((op, position) => Object.assign(op, {
    op_id: op.op_id || uuid(), at, batch, position, rank: lastRank, owner: me(), household: hid()
  }));
  for (const op of ops) applyLocal(op);
  try { await idb.outPut(ops); }
  catch (error) {
    if (navigator.onLine) void refresh().catch(() => {});
    throw error;
  }
  S.pending = (await idb.outAll()).filter(belongsToCurrentUser).length;
  persist(); emit(); flush();
}

let flushing = false;
export async function flush() {
  if (flushing || !S.user || !S.household || !navigator.onLine) return;
  const user = S.user.id;
  const household = S.household.id;
  let reconcile = false;
  flushing = true;
  try {
    while (navigator.onLine && S.user?.id === user && S.household?.id === household) {
      const ops = sortOps((await idb.outAll()).filter(belongsToCurrentUser));
      if (!ops.length) break;
      for (const op of ops) {
        if (!navigator.onLine || S.user?.id !== user || S.household?.id !== household) return;
        const tbl = sb.from(op.table);
        let res;
        if (op.type === 'scan_product') res = await sb.rpc('hf_scan_product', {
          p_product: op.rows.products, p_barcode: op.rows.product_barcodes,
          p_inventory: op.rows.inventory, p_price: op.rows.price_observations || null
        });
        else if (op.type === 'insert') res = await tbl.upsert(op.row, { onConflict: 'id', ignoreDuplicates: true });
        else if (op.type === 'upsert') res = await tbl.upsert(op.row, { onConflict: op.onConflict || 'id' });
        else if (op.type === 'update') res = await tbl.update(op.patch).eq('id', op.id);
        else if (op.type === 'delete') res = await tbl.delete().eq('id', op.id);
        if (res?.error) {
          // Permanent data errors should leave the queue so unrelated changes can sync.
          if (!['23505', '23503', '23514', '42501', 'PGRST116'].includes(res.error.code)) return;
          console.warn('HomeFlow: operación descartada', op.table, res.error.code);
          window.dispatchEvent(new CustomEvent('hf-sync-error', { detail: res.error.message }));
          reconcile = true;
        }
        if (op.table === 'expense_transactions' && op.type === 'insert') reconcile = true;
        await idb.outDel(op.op_id);
      }
    }
  } catch (error) { console.warn('HomeFlow sync', error); }
  finally {
    flushing = false;
    S.pending = (await idb.outAll().catch(() => [])).filter(belongsToCurrentUser).length;
    if (reconcile && S.user?.id === user && S.household?.id === household) await refresh().catch(() => {});
    emit();
  }
}

window.addEventListener('online', () => {
  S.online = true;
  emit();
  flush().then(refresh).catch(() => {});
});
window.addEventListener('offline', () => { S.online = false; emit(); });
setInterval(() => { if (S.pending) flush(); }, 20000);

// ---------- Tiempo real: lo que marca Wendy aparece en el teléfono de Juan ----------
let channel, rtTimer;
export function startRealtime() {
  if (channel || !S.household) return;
  const hid = S.household.id;
  const again = () => { clearTimeout(rtTimer); rtTimer = setTimeout(() => { if (!flushing) refresh().catch(() => {}); }, 600); };
  channel = sb.channel('hf-' + hid);
  for (const table of ['shopping_list_items', 'inventory', 'expense_transactions', 'price_observations', 'budget_periods', 'products', 'product_barcodes', 'hf_meals']) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `household_id=eq.${hid}` }, table === 'hf_meals' ? () => refreshMeals().catch(() => {}) : again);
  }
  channel.subscribe();
}
export function stopRealtime() { if (channel) sb.removeChannel(channel); channel = null; }

// ---------- Acciones del hogar ----------
const hid = () => S.household.id;
const me = () => S.user.id;

/** Pone un producto en la lista de la semana (o lo reactiva si ya estaba). */
export async function addToList(productId, { source = 'manual', quantity, priority = 'essential', planned = true } = {}) {
  const p = productById(productId); if (!p || !S.period) return;
  let existing = S.items.find(i => i.product_id === productId);
  const scope = S.period.id;
  const listId = existing?.id || await stableId(scope + ':shopping:' + productId);
  if (scope !== S.period?.id) return;
  existing ||= S.items.find(i => i.product_id === productId);
  if (existing) {
    if (existing.status === 'needed' || existing.status === 'in_cart') return existing;
    await enqueue({ table: 'shopping_list_items', type: 'update', id: existing.id, patch: { status: 'needed', source } });
    return existing;
  }
  const row = {
    id: listId, op_id: uuid(), household_id: hid(), period_id: scope, product_id: productId,
    store_id: p.default_store_id, quantity: quantity ?? Number(p.default_qty || 1), status: 'needed',
    priority, planned, source, requested_by: me()
  };
  await enqueue({ table: 'shopping_list_items', type: 'insert', row });
  return row;
}

export async function removeFromList(item) {
  const ex = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated' && !e.superseded_by);
  const ops = [];
  if (ex) ops.push({ table: 'expense_transactions', type: 'delete', id: ex.id });
  ops.push({ table: 'shopping_list_items', type: 'delete', id: item.id });
  await enqueue(...ops);
}

export async function updateItem(item, patch) {
  const ops = [{ table: 'shopping_list_items', type: 'update', id: item.id, patch }];
  const ex = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated' && !e.superseded_by);
  if (ex && patch.quantity) ops.push({ table: 'expense_transactions', type: 'update', id: ex.id, patch: { quantity: patch.quantity, amount: undefined } });
  await enqueue(...ops);
}

export async function toggleClaim(item) {
  const mine = item.claimed_by === me();
  await updateItem(item, mine ? { claimed_by: null, claimed_at: null } : { claimed_by: me(), claimed_at: new Date().toISOString() });
}

/** En la tienda: marcar comprado resta del presupuesto (gasto estimado). Desmarcar lo devuelve. */
export async function toggleBought(item) {
  const p = productById(item.product_id); if (!p) return;
  const store = item.store_id || p.default_store_id;
  const existing = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated' && !e.superseded_by);
  if (item.status === 'bought') {
    const ops = [{ table: 'shopping_list_items', type: 'update', id: item.id, patch: { status: 'needed' } }];
    if (existing) ops.push({ table: 'expense_transactions', type: 'delete', id: existing.id });
    await enqueue(...ops);
    return;
  }
  const lp = latestPrice(p.id, store);
  const ops = [{ table: 'shopping_list_items', type: 'update', id: item.id, patch: { status: 'bought' } }];
  if (!existing) ops.push({
    table: 'expense_transactions', type: 'insert', row: {
      id: uuid(), op_id: uuid(), household_id: hid(), period_id: S.period.id, product_id: p.id,
      shopping_item_id: item.id, store_id: store, description: p.name, quantity: Number(item.quantity),
      unit_price: Number(lp?.price || 0), tax_rate_pct: taxRate(p, store), kind: 'estimated',
      budget_category: p.budget_category, exclude_from_household: p.budget_category === 'business', created_by: me()
    }
  });
  // Al comprarlo, en la cocina queda "Hay"
  const inv = invFor(p.id);
  const patch = { status: 'available', quantity: null, quantity_known: false, updated_by: me(), updated_at: new Date().toISOString() };
  if (inv) ops.push({ table: 'inventory', type: 'update', id: inv.id, patch });
  else ops.push({ table: 'inventory', type: 'insert', row: { ...patch, id: uuid(), household_id: hid(),
    product_id: p.id, location: p.storage_location || 'pantry' } });
  ops.push({ table: 'inventory_movements', type: 'insert', row: { id: uuid(), op_id: uuid(), household_id: hid(), product_id: p.id, kind: 'purchase', quantity: Number(item.quantity), reason: 'shopping', created_by: me() } });
  await enqueue(...ops);
}

/** Precio visto en el estante: queda en el historial y corrige el gasto si ya estaba comprado. */
export async function setShelfPrice(item, price) {
  const p = productById(item.product_id); if (!p) return;
  const store = item.store_id || p.default_store_id;
  const row = {
    id: uuid(), household_id: hid(), product_id: p.id, store_id: store, price: Number(price),
    pack_qty: p.package_size || null, pack_unit: p.package_unit || null, source: 'shelf', observed_on: today(), created_by: me()
  };
  const ops = [{ table: 'price_observations', type: 'insert', row }];
  const ex = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated' && !e.superseded_by);
  // amount es columna calculada en la base; localmente se borra y se recalcula con cantidad × precio
  if (ex) ops.push({ table: 'expense_transactions', type: 'update', id: ex.id, patch: { unit_price: Number(price), amount: undefined } });
  await enqueue(...ops);
}

/** Cocina: Hay / Poco / Se acabó. Poco y Se acabó mandan el producto a la lista. */
export async function setStock(productId, status) {
  const p = productById(productId); if (!p) return;
  let inv = invFor(productId);
  const now = new Date().toISOString();
  const ops = [];
  if (inv) ops.push({ table: 'inventory', type: 'update', id: inv.id, patch: {
    status, updated_by: me(), updated_at: now,
    ...(status === 'out' || inv.status === 'out' ? { quantity: null, quantity_known: false } : {})
  } });
  else ops.push({ table: 'inventory', type: 'insert', row: { id: uuid(), household_id: hid(), product_id: productId, location: p.storage_location || 'pantry', status, updated_by: me(), updated_at: now } });
  if (status === 'out') ops.push({ table: 'inventory_movements', type: 'insert', row: { id: uuid(), op_id: uuid(), household_id: hid(), product_id: productId, kind: 'ran_out', reason: 'kitchen', created_by: me() } });
  await enqueue(...ops);
  if (status === 'out' || status === 'low') await addToList(productId, { source: 'kitchen', priority: status === 'out' ? 'essential' : 'convenient' });
}

export function productForCode(code) {
  const unpadded = s => s.replace(/^0+(?=\d{6})/, '');
  const bc = S.barcodes.find(b => b.code === code)
    || S.barcodes.find(b => unpadded(b.code) === unpadded(code));
  return bc ? productById(bc.product_id) : null;
}

export async function setHabitual(productId, isStaple) {
  if (!productById(productId)) return;
  await enqueue({ table: 'products', type: 'update', id: productId, patch: { is_staple: isStaple } });
}

export async function saveNutritionLabel(productId, nutritionLabel) {
  if (!productById(productId)) return;
  await enqueue({ table: 'products', type: 'update', id: productId, patch: { nutrition_label: nutritionLabel } });
}

export async function saveOpenFoodFacts(productId, facts) {
  const product = productForCode(facts.code);
  if (!product || product.id !== productId || product.open_food_facts) return;
  await enqueue({ table: 'products', type: 'update', id: productId, patch: { open_food_facts: facts } });
}

export async function skipPendingItem(item) {
  if (!item || !['needed', 'in_cart'].includes(item.status)) return;
  await updateItem(item, { status: 'skipped', claimed_by: null, claimed_at: null });
}

export async function setInventoryQuantity(product, inventory, quantity, unit, { confirmAvailable = false } = {}) {
  const unknownStatus = confirmAvailable ? 'available' : (inventory?.status || 'unknown');
  const status = quantity === 0 ? 'out' : quantity === null ? unknownStatus
    : ['low', 'expiring'].includes(inventory?.status) ? inventory.status : 'available';
  const patch = { quantity, unit: quantity === null ? null : unit, quantity_known: quantity !== null,
    status, updated_by: me(), updated_at: new Date().toISOString() };
  await enqueue(inventory ? { table: 'inventory', type: 'update', id: inventory.id, patch }
    : { table: 'inventory', type: 'insert', row: { ...patch, id: uuid(), household_id: hid(),
      product_id: product.id, location: product.storage_location || 'pantry' } });
  if (quantity === 0) await addToList(product.id, { source: 'kitchen' });
}

export async function linkBarcode(productId, code) {
  const known = productForCode(code);
  if (known) return known.id === productId;
  await enqueue({ table: 'product_barcodes', type: 'insert', row: { id: uuid(), household_id: hid(), product_id: productId, code } });
  return true;
}

async function stableId(key) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  hash[6] = (hash[6] & 15) | 128;
  hash[8] = (hash[8] & 63) | 128;
  const hex = Array.from(hash.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export async function createProduct(f) {
  const code = f.code;
  if (code && productForCode(code)) return productForCode(code);
  const scope = hid();
  const scanId = code ? await stableId(scope + ':barcode:' + code.replace(/^0+(?=\d{6})/, '')) : null;
  const inventoryId = scanId ? await stableId(scanId + ':inventory') : uuid();
  if (S.household?.id !== scope) throw new Error('household_changed');
  if (code && productForCode(code)) return productForCode(code);
  const row = {
    id: scanId || uuid(), household_id: hid(), name: f.name.trim(), brand: f.brand?.trim() || null, category: f.category || 'Otros',
    package_label: f.package_label || null, default_store_id: f.store_id || null, tax_category: f.tax_category || 'food',
    budget_category: f.budget_category || 'food', is_staple: !!f.is_staple, default_qty: 1,
    storage_location: f.storage_location || 'pantry', sort_order: 9000
  };
  if (f.nutrition_label) row.nutrition_label = f.nutrition_label;
  if (f.facts) Object.assign(row, { open_food_facts: f.facts, package_size: f.facts.packageSize,
    package_unit: f.facts.packageUnit });
  const ops = [{ table: 'products', type: 'insert', row }];
  if (f.price !== '' && f.price != null && row.default_store_id) ops.push({ table: 'price_observations', type: 'insert', row: { id: uuid(), household_id: hid(), product_id: row.id, store_id: row.default_store_id, price: Number(f.price), source: 'shelf', observed_on: today(), created_by: me() } });
  ops.push({ table: 'inventory', type: 'insert', row: { id: inventoryId, household_id: hid(), product_id: row.id, location: row.storage_location, status: 'unknown', updated_by: me() } });
  if (code) {
    const rows = Object.fromEntries(ops.map(op => [op.table, op.row]));
    rows.product_barcodes = { id: uuid(), household_id: hid(), product_id: row.id, code };
    await enqueue({ table: 'products', type: 'scan_product', rows });
  } else await enqueue(...ops);
  return row;
}

export async function setMyLanguage(l) {
  if (!S.member) return;
  S.member.language = l;
  await sb.from('household_members').update({ language: l }).eq('id', S.member.id);
  persist();
}

export async function closeWeek() {
  const { data, error } = await sb.rpc('close_week', { p_period: S.period.id });
  if (error) throw error;
  await refresh();
  return data;
}

export async function membersList() {
  const { data } = await sb.from('household_members').select('display_name,role,user_id').eq('household_id', hid());
  return data || [];
}
