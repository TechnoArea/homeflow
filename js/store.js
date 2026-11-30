// Datos de HomeFlow: Supabase (la verdad) + copia local en IndexedDB + cola offline con op_id.
// Cada cambio se aplica al instante en pantalla, se guarda en la cola y sube cuando hay internet.
// El op_id hace que la misma operación nunca se aplique dos veces aunque se reintente.
import { createClient } from '../vendor/supabase.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'hf_auth' }
});

const uuid = () => crypto.randomUUID();
const today = () => new Date().toLocaleDateString('en-CA'); // AAAA-MM-DD en hora local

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
    outPut: op => tx('outbox', 'readwrite', s => s.put(op)),
    outDel: id => tx('outbox', 'readwrite', s => s.delete(id))
  };
})();

// ---------- Estado ----------
export const S = {
  user: null, member: null, household: null,
  stores: [], taxes: [], products: [], barcodes: [], prices: [], inventory: [],
  period: null, items: [], expenses: [],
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
  barcodes: S.barcodes, prices: S.prices, inventory: S.inventory, period: S.period, items: S.items, expenses: S.expenses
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
export function itemEstimate(item) {
  const p = productById(item.product_id); if (!p) return 0;
  const store = item.store_id || p.default_store_id;
  const lp = latestPrice(p.id, store); if (!lp) return 0;
  return Math.round(Number(item.quantity) * Number(lp.price) * (1 + taxRate(p, store) / 100) * 100) / 100;
}
export function invFor(productId) { return S.inventory.find(i => i.product_id === productId); }
export function summary() {
  const budget = Number(S.period?.budget || 0);
  const live = S.expenses.filter(e => !e.exclude_from_household);
  const confirmed = sum(live.filter(e => e.kind === 'confirmed'));
  const estimated = sum(live.filter(e => e.kind === 'estimated' && !e.superseded_by));
  const listTotal = S.items.filter(i => i.status === 'needed' || i.status === 'in_cart').reduce((a, i) => a + itemEstimate(i), 0);
  return { budget, confirmed, estimated, spent: confirmed + estimated, remaining: budget - confirmed - estimated, listTotal };
}
const sum = arr => arr.reduce((a, e) => a + Number(e.amount ?? amountOf(e)), 0);
const amountOf = e => Math.round(Number(e.quantity) * Number(e.unit_price) * (1 + Number(e.tax_rate_pct) / 100) * 100) / 100;

// ---------- Carga ----------
export async function loadSnapshot() {
  const snap = await idb.get('snapshot').catch(() => null);
  if (snap) { Object.assign(S, snap); S.ready = !!S.household; }
  S.pending = (await idb.outAll().catch(() => [])).length;
  emit();
}

async function q(promise) { const { data, error } = await promise; if (error) throw error; return data; }

export async function refresh() {
  if (!S.user) return;
  const member = (await q(sb.from('household_members').select('*').eq('user_id', S.user.id).order('created_at').limit(1)))[0];
  if (!member) { S.member = null; S.household = null; S.ready = true; emit(); return; }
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
  Object.assign(S, { member, household, stores, taxes, products, barcodes, prices, inventory, period, items, expenses, ready: true });
  // Las operaciones que todavía no han subido se vuelven a aplicar encima de lo que llegó del servidor
  for (const op of await idb.outAll()) applyLocal(op);
  persist(); emit();
}

// ---------- Sesión ----------
export async function initAuth(onChange) {
  const { data } = await sb.auth.getSession();
  S.user = data.session?.user || null;
  sb.auth.onAuthStateChange((_e, session) => {
    const was = S.user?.id; S.user = session?.user || null;
    if (was !== S.user?.id) onChange();
  });
  return S.user;
}
export async function signIn(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error;
  await sb.rpc('accept_invites');
}
export async function signUp(email, password) {
  const { data, error } = await sb.auth.signUp({ email, password }); if (error) throw error;
  if (data.session) await sb.rpc('accept_invites');
  return !!data.session;
}
export async function signOut() {
  await sb.auth.signOut(); await idb.clear();
  Object.assign(S, { user: null, member: null, household: null, stores: [], taxes: [], products: [], barcodes: [], prices: [], inventory: [], period: null, items: [], expenses: [], ready: false, pending: 0 });
  emit();
}
export async function afterLogin() { try { await sb.rpc('accept_invites'); } catch {} }

// ---------- Cola offline ----------
// op = { op_id, table, type: insert|update|delete|upsert, row?, id?, patch?, onConflict? }
const COLL = { shopping_list_items: 'items', expense_transactions: 'expenses', inventory: 'inventory', products: 'products', product_barcodes: 'barcodes', price_observations: 'prices' };

function applyLocal(op) {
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

async function enqueue(...ops) {
  for (const op of ops) {
    op.op_id ||= uuid(); op.at = new Date().toISOString();
    applyLocal(op); await idb.outPut(op);
  }
  S.pending = (await idb.outAll()).length;
  persist(); emit(); flush();
}

let flushing = false;
export async function flush() {
  if (flushing || !S.user || !navigator.onLine) return;
  flushing = true;
  try {
    const ops = (await idb.outAll()).sort((a, b) => a.at.localeCompare(b.at));
    for (const op of ops) {
      const tbl = sb.from(op.table);
      let res;
      if (op.type === 'insert') res = await tbl.upsert(op.row, { onConflict: 'id', ignoreDuplicates: true });
      else if (op.type === 'upsert') res = await tbl.upsert(op.row, { onConflict: op.onConflict || 'id' });
      else if (op.type === 'update') res = await tbl.update(op.patch).eq('id', op.id);
      else if (op.type === 'delete') res = await tbl.delete().eq('id', op.id);
      if (res?.error) {
        // Errores de datos (duplicado, permiso) no se arreglan reintentando: se descarta y se avisa
        const permanent = ['23505', '23503', '23514', '42501', 'PGRST116'].includes(res.error.code);
        if (!permanent) break;
        console.warn('HomeFlow: operación descartada', op, res.error);
        window.dispatchEvent(new CustomEvent('hf-sync-error', { detail: res.error.message }));
      }
      await idb.outDel(op.op_id);
    }
  } catch (e) { console.warn('HomeFlow sync', e); }
  finally {
    S.pending = (await idb.outAll()).length; flushing = false; emit();
  }
}

window.addEventListener('online', () => { S.online = true; emit(); flush().then(refresh); });
window.addEventListener('offline', () => { S.online = false; emit(); });
setInterval(() => { if (S.pending) flush(); }, 20000);

// ---------- Tiempo real: lo que marca Wendy aparece en el teléfono de Juan ----------
let channel, rtTimer;
export function startRealtime() {
  if (channel || !S.household) return;
  const hid = S.household.id;
  const again = () => { clearTimeout(rtTimer); rtTimer = setTimeout(() => { if (!flushing) refresh().catch(() => {}); }, 600); };
  channel = sb.channel('hf-' + hid);
  for (const table of ['shopping_list_items', 'inventory', 'expense_transactions', 'price_observations', 'budget_periods']) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `household_id=eq.${hid}` }, again);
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
  const existing = S.items.find(i => i.product_id === productId);
  if (existing) {
    if (existing.status === 'needed' || existing.status === 'in_cart') return existing;
    await enqueue({ table: 'shopping_list_items', type: 'update', id: existing.id, patch: { status: 'needed', source } });
    return existing;
  }
  const row = {
    id: uuid(), op_id: uuid(), household_id: hid(), period_id: S.period.id, product_id: productId,
    store_id: p.default_store_id, quantity: quantity ?? Number(p.default_qty || 1), status: 'needed',
    priority, planned, source, requested_by: me()
  };
  await enqueue({ table: 'shopping_list_items', type: 'insert', row });
  return row;
}

export async function removeFromList(item) {
  const ex = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated');
  const ops = [];
  if (ex) ops.push({ table: 'expense_transactions', type: 'delete', id: ex.id });
  ops.push({ table: 'shopping_list_items', type: 'delete', id: item.id });
  await enqueue(...ops);
}

export async function updateItem(item, patch) {
  const ops = [{ table: 'shopping_list_items', type: 'update', id: item.id, patch }];
  const ex = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated');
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
  const existing = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated');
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
  if (inv) ops.push({ table: 'inventory', type: 'update', id: inv.id, patch: { status: 'available', updated_by: me(), updated_at: new Date().toISOString() } });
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
  const ex = S.expenses.find(e => e.shopping_item_id === item.id && e.kind === 'estimated');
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
  if (inv) ops.push({ table: 'inventory', type: 'update', id: inv.id, patch: { status, updated_by: me(), updated_at: now } });
  else ops.push({ table: 'inventory', type: 'insert', row: { id: uuid(), household_id: hid(), product_id: productId, location: p.storage_location || 'pantry', status, updated_by: me(), updated_at: now } });
  if (status === 'out') ops.push({ table: 'inventory_movements', type: 'insert', row: { id: uuid(), op_id: uuid(), household_id: hid(), product_id: productId, kind: 'ran_out', reason: 'kitchen', created_by: me() } });
  await enqueue(...ops);
  if (status === 'out' || status === 'low') await addToList(productId, { source: 'kitchen', priority: status === 'out' ? 'essential' : 'convenient' });
}

/** "Se acabó" con el escáner. */
export async function ranOutByCode(code) {
  const bc = S.barcodes.find(b => b.code === code);
  if (!bc) return null;
  await setStock(bc.product_id, 'out');
  const it = S.items.find(i => i.product_id === bc.product_id);
  if (it && it.source !== 'scan' && it.status === 'needed') await updateItem(it, { source: 'scan' });
  return productById(bc.product_id);
}

export async function linkBarcode(productId, code) {
  await enqueue({ table: 'product_barcodes', type: 'insert', row: { id: uuid(), household_id: hid(), product_id: productId, code } });
}

export async function createProduct(f) {
  const row = {
    id: uuid(), household_id: hid(), name: f.name.trim(), brand: f.brand || null, category: f.category || 'Otros',
    package_label: f.package_label || null, default_store_id: f.store_id || null, tax_category: f.tax_category || 'food',
    budget_category: f.budget_category || 'food', is_staple: !!f.is_staple, default_qty: 1,
    storage_location: f.storage_location || 'pantry', sort_order: 9000
  };
  const ops = [{ table: 'products', type: 'insert', row }];
  if (f.price) ops.push({ table: 'price_observations', type: 'insert', row: { id: uuid(), household_id: hid(), product_id: row.id, store_id: row.default_store_id, price: Number(f.price), source: 'shelf', observed_on: today(), created_by: me() } });
  ops.push({ table: 'inventory', type: 'insert', row: { id: uuid(), household_id: hid(), product_id: row.id, location: row.storage_location, status: 'unknown', updated_by: me() } });
  await enqueue(...ops);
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
