import { USDA } from './usda.js';

export const SLOTS = ['breakfast', 'lunch', 'lunchbox_1', 'lunchbox_2', 'dinner'];
export const MEAL_PLANS = {
  household: ['breakfast', 'lunchbox_1', 'lunchbox_2', 'dinner'],
  breakfast: ['breakfast'],
  work_lunch: ['lunch'],
  school_lunch: ['lunchbox_1', 'lunchbox_2'],
  family_dinner: ['dinner']
};
export const METRICS = ['kcal', 'protein', 'carbs', 'fat'];
export const UNITS = ['g', 'ml', 'unit', 'pack'];

const measure = {
  g: ['g', 1], kg: ['g', 1000], oz: ['g', 28.349523125], lb: ['g', 453.59237],
  ml: ['ml', 1], l: ['ml', 1000], fl_oz: ['ml', 29.5735295625], gal: ['ml', 3785.411784],
  unit: ['unit', 1], pack: ['pack', 1]
};
const usdaByKey = new Map(USDA.map(food => ['u:' + food.fdc, food]));
const normalize = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const usdaByName = new Map(USDA.flatMap(food => [food.es, food.en].map(name => [normalize(name), food])));
const productKey = id => 'p:' + id;

export function localDate(d = new Date()) {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

export function daysFrom(start, days) {
  const date = new Date(start + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isFinite(+date)
      || date.toISOString().slice(0, 10) !== start) throw new Error('invalid_date');
  return Array.from({ length: days }, (_, offset) => new Date(+date + offset * 86400000).toISOString().slice(0, 10));
}

export function expectedSlots(dates, approved = [], slots = SLOTS) {
  const picked = new Set(approved.map(meal => meal.meal_date + ':' + meal.slot));
  return dates.flatMap(meal_date => {
    const weekday = new Date(meal_date + 'T12:00:00Z').getUTCDay();
    return slots.filter(slot => (weekday !== 0 && weekday !== 6) || !slot.startsWith('lunchbox'))
      .filter(slot => !picked.has(meal_date + ':' + slot))
      .map(slot => ({ meal_date, slot }));
  });
}

export function requestedMeals(dates, approved, scope, familyServings) {
  const slots = scope ? MEAL_PLANS[scope] : SLOTS;
  return expectedSlots(dates, approved, slots).map(meal => ({
    ...meal,
    servings: meal.slot.startsWith('lunchbox') || (scope && meal.slot !== 'dinner') ? 1 : familyServings
  }));
}

function toBase(quantity, unit) {
  const value = Number(quantity);
  const factor = measure[unit];
  return factor && quantity != null && Number.isFinite(value) && value >= 0
    ? { amount: value * factor[1], unit: factor[0] } : null;
}

function stockFor(inv, p) {
  if (!inv.quantity_known) return null;
  const stock = toBase(inv.quantity, inv.unit);
  if (stock?.unit !== 'pack') return stock;
  const pack = toBase(p.package_size, p.package_unit);
  return pack?.amount && pack.unit !== 'pack' ? { amount: pack.amount * stock.amount, unit: pack.unit } : stock;
}

function seedStock(inventory, products) {
  const byProduct = new Map();
  for (const inv of inventory) {
    const product = products.get(inv.product_id);
    if (!product || !['available', 'low', 'expiring', 'unknown'].includes(inv.status)) continue;
    const entries = byProduct.get(inv.product_id) || [];
    entries.push({ stock: inv.status === 'unknown' ? null : stockFor(inv, product), expires: inv.expires_on });
    byProduct.set(inv.product_id, entries);
  }
  for (const entries of byProduct.values()) entries.sort((a, b) =>
    (a.expires || '9999-12-31').localeCompare(b.expires || '9999-12-31'));
  return byProduct;
}

function listedStock(items, products) {
  const entries = new Map();
  for (const item of items) {
    const product = products.get(item.product_id);
    const quantity = Number(item.quantity);
    if (!product || !['needed', 'in_cart'].includes(item.status) || !(quantity > 0)) continue;
    const pack = toBase(product.package_size, product.package_unit);
    entries.set(product.id, pack?.amount > 0
      ? { amount: pack.amount * quantity, unit: pack.unit }
      : null);
  }
  return entries;
}

function matchingFood(p) {
  return p?.brand ? null : usdaByName.get(normalize(p?.name));
}

function genericMatch(food, products) {
  if (!food) return null;
  const matches = [...products.values()].filter(product => matchingFood(product)?.fdc === food.fdc);
  return matches.length === 1 ? matches[0] : null;
}

/** @param {{ product_id: string, quantity: number | string, status: string }[] | null} [shoppingItems] */
export function catalogFor(products, inventory, date, lang, shoppingItems = null) {
  const byId = new Map(products.map(p => [p.id, p]));
  const homeOnly = shoppingItems !== null;
  const stock = seedStock(homeOnly ? inventory.filter(row => row.status !== 'unknown') : inventory, byId);
  const listed = listedStock(shoppingItems || [], byId);
  const household = products.map(p => {
    const usable = (stock.get(p.id) || []).filter(entry => !entry.expires || entry.expires >= date);
    const totals = {};
    for (const { stock: measured } of usable) {
      if (measured?.amount > 0) totals[measured.unit] = (totals[measured.unit] || 0) + measured.amount;
    }
    const units = Object.keys(totals);
    const onList = listed.has(p.id);
    const pending = listed.get(p.id);
    const uncertain = usable.some(entry => !entry.stock);
    if (homeOnly && !units.length && !uncertain && !onList) return null;
    const packageUnit = toBase(1, p.package_unit)?.unit;
    const allowed = [...new Set([...units, ...(pending ? [pending.unit] : [])])];
    if (!allowed.length) allowed.push(packageUnit || 'g');
    return {
      key: productKey(p.id), label: p.name.slice(0, 120), allowed,
      quantities: Object.fromEntries(Object.entries(totals).map(([unit, amount]) => [unit, Math.round(amount * 1000) / 1000])),
      uncertain,
      ...(onList ? { pending_purchase: pending || { quantity_unknown: true } } : {}),
      expires: usable.find(entry => entry.expires)?.expires || null
    };
  }).filter(Boolean).sort((a, b) => Number(!!Object.keys(b.quantities).length) - Number(!!Object.keys(a.quantities).length)
    || (a.expires || '9999').localeCompare(b.expires || '9999') || Number(b.uncertain) - Number(a.uncertain))
    .slice(0, 150);
  if (homeOnly) return household;
  const used = new Set(household.map(item => matchingFood(byId.get(item.key.slice(2)))?.fdc));
  return [
    ...household,
    ...USDA.filter(food => !used.has(food.fdc)).map(food => ({
      key: 'u:' + food.fdc, label: food[lang], allowed: ['g'], quantities: {}, uncertain: false, expires: null
    }))
  ];
}

function nutrientValues(nutrients, limit) {
  return Object.fromEntries(METRICS.map(metric => {
    const value = nutrients?.[metric];
    return [metric, typeof value === 'number' && Number.isFinite(value) && value >= 0
      && value <= (metric === 'kcal' ? 1000 : 100) * limit ? value : null];
  }));
}

const hasValues = values => METRICS.some(metric => values[metric] !== null);

export function labelNutrition(label) {
  if (!label || !['g', 'ml', 'serving'].includes(label.basis)) return null;
  const amount = label.basis === 'serving' ? 1 : label.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 10000) return null;
  const values = nutrientValues(label.nutrients, label.basis === 'serving' ? 10 : amount / 100);
  return hasValues(values) ? { basis: label.basis, amount, values, source: { type: 'label' } } : null;
}

function offNutrition(facts) {
  if (!['g', 'ml'].includes(facts?.basis) || !/^\d{6,14}$/.test(facts.code)) return null;
  const values = nutrientValues(facts.nutrients, 1);
  return hasValues(values) ? { basis: facts.basis, amount: 100, values, source: { type: 'off', id: facts.code } } : null;
}

function usdaNutrition(food) {
  return food ? { basis: 'g', amount: 100, values: food.per100g,
    source: { type: 'usda', id: food.fdc, description: food.description } } : null;
}

function productNutritionOptions(product) {
  const label = labelNutrition(product?.nutrition_label);
  const off = offNutrition(product?.open_food_facts);
  if (label && off && label.basis === off.basis
      && METRICS.some(metric => label.values[metric] === null && off.values[metric] !== null)) {
    const values = Object.fromEntries(METRICS.map(metric => [metric, label.values[metric]
      ?? (off.values[metric] === null ? null : off.values[metric] * label.amount / off.amount)]));
    return [{ ...label, values, sources: [label.source, off.source] }, usdaNutrition(matchingFood(product))];
  }
  return [label, off, usdaNutrition(matchingFood(product))];
}

export function productNutrition(product) {
  return productNutritionOptions(product).find(Boolean) || null;
}

function nutritionFacts(key, product, unit) {
  if (key.startsWith('u:')) return unit === 'g' ? usdaNutrition(usdaByKey.get(key)) : null;
  if (!['g', 'ml'].includes(unit)) return null;
  return productNutritionOptions(product).find(entry => entry?.basis === unit) || null;
}

export function recipeNutrition(ingredients, products, servings) {
  const byId = new Map(products.map(product => [product.id, product]));
  const values = Object.fromEntries(METRICS.map(metric => [metric, { value: 0, covered: 0 }]));
  const sources = new Map();
  for (const ingredient of ingredients) {
    const product = ingredient.key.startsWith('p:') ? byId.get(ingredient.key.slice(2)) : null;
    let { amount, unit } = ingredient;
    if (unit === 'pack' && product) {
      const pack = toBase(product.package_size, product.package_unit);
      if (pack?.amount && pack.unit !== 'pack') { amount *= pack.amount; unit = pack.unit; }
    }
    const facts = nutritionFacts(ingredient.key, product, unit);
    if (!facts) continue;
    for (const reference of facts.sources || [facts.source]) {
      const source = reference.type === 'label' ? { ...reference, id: ingredient.key, description: ingredient.label } : reference;
      sources.set(source.type + source.id, source);
    }
    for (const metric of METRICS) {
      const value = facts.values[metric];
      if (value == null) continue;
      values[metric].covered++;
      values[metric].value += value * amount / facts.amount / servings;
    }
  }
  for (const metric of METRICS) {
    const entry = values[metric];
    entry.value = entry.covered ? Math.round(entry.value * 10) / 10 : null;
  }
  return { values, sources: [...sources.values()] };
}

function boundedText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

export function validateRecipes(raw, wanted, catalog, products, familyServings) {
  if (!Array.isArray(raw?.meals) || raw.meals.length !== wanted.length) throw new Error('invalid_menu: slots');
  const candidates = new Map(catalog.map(food => [food.key, food]));
  const expected = new Map(wanted.map(meal => [meal.meal_date + ':' + meal.slot, meal.servings]));
  return raw.meals.map(meal => {
    const { meal_date, slot, title, steps } = meal;
    const id = meal_date + ':' + slot;
    const servings = expected.get(id) ?? (slot?.startsWith('lunchbox') ? 1 : familyServings);
    if (!expected.delete(id) || !boundedText(title, 100)
        || !Array.isArray(steps) || steps.length < 1 || steps.length > 5 || !steps.every(step => boundedText(step, 350))
        || !Array.isArray(meal.ingredients) || meal.ingredients.length < 2 || meal.ingredients.length > 10) {
      throw new Error('invalid_menu: recipe');
    }
    const seen = new Set();
    const ingredients = meal.ingredients.map(({ key, amount, unit }) => {
      const food = candidates.get(key);
      const max = (unit === 'g' || unit === 'ml' ? 1200 : 12) * servings;
      if (!food?.allowed.includes(unit) || seen.has(key) || !Number.isFinite(amount) || amount <= 0
          || amount > max || Math.abs(Math.round(amount * 1000) - amount * 1000) > 0.00001) throw new Error('invalid_menu: ingredient');
      seen.add(key);
      return { key, amount, unit, label: food.label };
    });
    return { meal_date, slot, recipe: { title, steps, servings, ingredients, nutrition: recipeNutrition(ingredients, products, servings) } };
  });
}

export function allocateMeals(rows, products, inventory, shoppingItems = []) {
  const byId = new Map(products.map(product => [product.id, product]));
  const stock = seedStock(inventory, byId);
  const listed = listedStock(shoppingItems, byId);
  const order = [...rows].sort((a, b) => a.meal_date.localeCompare(b.meal_date)
    || SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  return order.map(meal => ({
    ...meal,
    needs: meal.recipe.ingredients.map(ingredient => {
      const product = ingredient.key.startsWith('p:') ? byId.get(ingredient.key.slice(2))
        : genericMatch(usdaByKey.get(ingredient.key), byId);
      let remaining = ingredient.amount;
      let uncertain = false;
      for (const entry of stock.get(product?.id) || []) {
        if (entry.expires && entry.expires < meal.meal_date) continue;
        if (!entry.stock || entry.stock.unit !== ingredient.unit) { uncertain = true; continue; }
        const used = Math.min(remaining, entry.stock.amount);
        entry.stock.amount -= used;
        remaining -= used;
      }
      let fromList = 0;
      const pending = listed.get(product?.id);
      if (pending?.unit === ingredient.unit) {
        fromList = Math.min(remaining, pending.amount);
        pending.amount -= fromList;
        remaining -= fromList;
      }
      const listedQuantityUnknown = pending === null && remaining > 0;
      remaining = Math.ceil(Math.max(0, remaining - 0.0000001) * 1000) / 1000;
      return { ...ingredient, productId: product?.id || null, remaining, fromList,
        listedQuantityUnknown, uncertain: remaining > 0 && (uncertain || listedQuantityUnknown) };
    })
  }));
}
