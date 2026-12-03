import { h, sheet, toast } from './ui.js';
import { getLang, money, shortDate, t } from './i18n.js';
import * as D from './store.js';
import { SUPABASE_URL } from './config.js';
import { allocateMeals, catalogFor, daysFrom, expectedSlots, localDate, MEAL_PLANS, METRICS } from '../supabase/functions/homeflow-intelligence/planner.js';

const { S } = D;
const quantity = ({ amount, unit }) => `${new Intl.NumberFormat(getLang(), { maximumFractionDigits: 3 }).format(amount)} ${t('unit_' + unit)}`;
const portions = servings => `${servings} ${t(servings === 1 ? 'one_serving' : 'servings')}`;
const belongs = (user, household) => S.user?.id === user && S.household?.id === household;
const statusMessages = {
  credits_inactive: 'planner_credits', credits_limit: 'planner_credits', provider_credit: 'planner_credits',
  pantry_insufficient: 'planner_home_shortage',
  ingredient_unavailable: 'planner_ingredient_unavailable',
  duplicate: 'planner_busy', busy: 'planner_busy', rate_limit: 'planner_rate',
  server_config: 'planner_not_ready', database_unavailable: 'planner_not_ready', invalid_menu: 'planner_invalid'
};

export function recipeText(value) {
  if (getLang() !== 'es' || typeof value !== 'string') return value;
  return value.replace(/\bBanana cruda sin cáscara\b/g, 'Banano crudo sin cáscara')
    .replace(/\bpl[áa]tano(s?)\b(?!\s+(?:machos?|verdes?|de cocinar|de freír)\b)/gi, (word, plural) => {
      const banana = 'banano' + plural.toLowerCase();
      if (word === word.toUpperCase()) return banana.toUpperCase();
      return word[0] === word[0].toUpperCase() ? 'B' + banana.slice(1) : banana;
    });
}

export function todayMeals(scope) {
  const slots = MEAL_PLANS[scope];
  return S.meals.filter(meal => meal.meal_date === localDate() && slots.includes(meal.slot))
    .sort((a, b) => slots.indexOf(a.slot) - slots.indexOf(b.slot));
}

const photoRequests = new Map();
const photoLoads = new WeakMap();
let photoQueue = Promise.resolve();

function recipePhoto(meal, observer) {
  const figure = h('figure', { class: 'recipe-photo' });
  if (!S.online || !meal?.revision) { figure.hidden = true; return figure; }
  const user = S.user?.id;
  const household = S.household?.id;
  const key = [user, household, meal.meal_date, meal.slot, meal.revision].join(':');
  const load = async () => {
    if (!figure.isConnected || !belongs(user, household)) return;
    let entry = photoRequests.get(key);
    if (!entry || entry.expires <= Date.now()) {
      entry = { expires: Infinity };
      const request = photoQueue.then(async () => {
        if (!belongs(user, household) || !S.online) return null;
        const result = await D.intelligence({
          action: 'recipe_photo', date: meal.meal_date, slot: meal.slot, revision: meal.revision
        });
        const url = result.url && new URL(result.url);
        return url?.origin === SUPABASE_URL && url.pathname.startsWith('/storage/v1/object/sign/recipe-photos/')
          ? url.href : null;
      }).catch(() => null).then(url => {
        entry.expires = Date.now() + (url ? 14 * 60 * 1000 : 60 * 1000);
        return url;
      });
      entry.request = request;
      photoRequests.set(key, entry);
      photoQueue = request;
    }
    const url = await entry.request;
    if (!figure.isConnected || !belongs(user, household)) return;
    if (!url) { figure.hidden = true; return; }
    const img = h('img', { src: url, alt: recipeText(meal.recipe.title), decoding: 'async' });
    img.addEventListener('error', () => { figure.hidden = true; }, { once: true });
    figure.replaceChildren(img, h('figcaption', { class: 'muted small' }, t('recipe_photo_caption')));
  };
  if (observer) { photoLoads.set(figure, load); observer.observe(figure); }
  else queueMicrotask(load);
  return figure;
}

function nutrition(recipe) {
  return h('section', { class: 'recipe-nutrition' },
    h('h3', {}, t('nutrition_serving')),
    h('dl', { class: 'nutrition-grid' }, METRICS.map(metric => {
      const item = recipe.nutrition.values[metric];
      const partial = item.covered > 0 && item.covered < recipe.ingredients.length;
      const value = item.value === null ? '—' : `${item.value} ${metric === 'kcal' ? 'kcal' : 'g'}`;
      return h('div', {}, h('dt', {}, t(metric)), h('dd', {}, value),
        h('small', {}, partial ? `${t('nutrition_partial')} (${item.covered}/${recipe.ingredients.length})`
          : item.value === null ? t('no_label_data') : null));
    })),
    h('p', { class: 'muted small' }, t('nutrition_note')),
    h('ul', { class: 'nutrition-sources' }, recipe.nutrition.sources.map(source => {
      if (source.type === 'label') return h('li', {}, t('manual_food_label'), ' · ', source.description);
      const off = source.type === 'off';
      const href = off ? 'https://world.openfoodfacts.org/product/' + encodeURIComponent(source.id)
        : 'https://fdc.nal.usda.gov/food-details/' + encodeURIComponent(source.id) + '/nutrients';
      return h('li', {}, h('a', { href, target: '_blank', rel: 'noopener noreferrer' },
        off ? 'Open Food Facts · ' + source.id : 'USDA · ' + source.description));
    })));
}

function missingIngredientLabel(item) {
  if (item.listedQuantityUnknown) return 'planner_confirm_list_amount';
  return item.uncertain ? 'verify_stock' : 'planner_extra_ingredient';
}

function recipeContent(recipe, needs = []) {
  return [
    h('p', {}, portions(recipe.servings)),
    h('h3', {}, t('ingredients')),
    h('ul', {}, recipe.ingredients.map((ingredient, index) => {
      const need = needs[index];
      return h('li', {}, `${quantity(ingredient)} · ${recipeText(ingredient.label)}`,
        need?.fromList ? h('small', { class: 'recipe-need' }, t('planner_list_ingredient'),
          ' · ', quantity({ amount: need.fromList, unit: need.unit })) : null,
        need?.remaining ? h('small', { class: 'recipe-need' },
          t(missingIngredientLabel(need)),
          ' · ', quantity({ amount: need.remaining, unit: need.unit })) : null);
    })),
    h('h3', {}, t('steps')),
    h('ol', {}, recipe.steps.map(step => h('li', {}, recipeText(step)))),
    nutrition(recipe)
  ];
}

function printRecipe(meal) {
  document.getElementById('recipe-print')?.remove();
  const print = h('article', { id: 'recipe-print' },
    h('p', {}, 'HomeFlow · ' + shortDate(meal.meal_date) + ' · ' + t(meal.slot)),
    h('h1', {}, recipeText(meal.recipe.title)), recipeContent(meal.recipe));
  document.body.append(print);
  document.body.classList.add('printing-recipe');
  window.addEventListener('afterprint', () => {
    print.remove();
    document.body.classList.remove('printing-recipe');
  }, { once: true });
  window.print();
}

function openRecipe(meal, back) {
  const user = S.user?.id;
  const household = S.household?.id;
  const approve = !meal.approved_at ? h('button', { class: 'btn primary wide', disabled: !S.online, onclick: async () => {
    if (!belongs(user, household)) return;
    approve.disabled = true;
    try {
      const accepted = await D.approveMeal(meal);
      await D.refreshMeals();
      toast(t(accepted ? 'approved' : 'recipe_changed'));
      s.close(); back();
    } catch { toast(t('planner_unavailable')); approve.disabled = false; }
  } }, t('approve')) : null;
  const s = sheet(recipeText(meal.recipe.title), [
    h('p', { class: 'eyebrow' }, shortDate(meal.meal_date), ' · ', t(meal.slot), ' · ', t(meal.approved_at ? 'approved' : 'draft')),
    recipePhoto(meal),
    recipeContent(meal.recipe, meal.needs),
    h('button', { class: 'btn wide', onclick: () => printRecipe(meal) }, t('print_recipe')),
    approve,
    h('button', { class: 'btn wide', onclick: () => { s.close(); back(); } }, t('meal_planner'))
  ], { tall: true });
}

function replenishment(rows, today) {
  const byDate = new Map();
  for (const meal of rows) {
    for (const item of meal.needs) {
      if (!item.remaining) continue;
      const entries = byDate.get(meal.meal_date) || new Map();
      const key = [item.productId || item.key, item.unit, missingIngredientLabel(item)].join(':');
      const line = entries.get(key) || { ...item, amount: 0 };
      line.amount += item.remaining;
      entries.set(key, line);
      byDate.set(meal.meal_date, entries);
    }
  }
  function group(dates, title) {
    return dates.length ? h('div', {},
      h('h3', {}, t(title)),
      dates.map(([date, entries]) => h('div', { class: 'meal-replenish' },
        date === today ? null : h('b', {}, shortDate(date)),
        h('ul', {}, [...entries.values()].map(item => h('li', {},
          `${quantity(item)} · ${recipeText(item.label)}`, h('small', { class: 'recipe-need' }, t(missingIngredientLabel(item))))))))) : null;
  }
  return rows.length ? h('section', { class: 'glass pad' },
    byDate.size ? [
      group([...byDate].filter(([date]) => date === today), 'planner_review_today'),
      group([...byDate].filter(([date]) => date > today), 'planner_review_later')
    ] : h('p', { class: 'muted small' }, t('planner_no_extras'))) : null;
}

function mealBudget() {
  if (!S.period) return null;
  const { remaining, listTotal, afterList, listUnpriced } = D.summary();
  return h('section', { class: 'glass pad' },
    h('p', {}, t('planner_balance'), ' · ', h('b', { class: remaining < 0 ? 'c-red' : null }, money(remaining))),
    h('p', {}, t('planner_list_cost'), ' · ', money(listTotal)),
    h('p', {}, t('planner_after_list'), ' · ', h('b', { class: afterList < 0 ? 'c-red' : null }, money(afterList))),
    listUnpriced ? h('p', { class: 'muted small' }, t('planner_unpriced'), ' · ', listUnpriced, '. ', t('planner_known_prices')) : null);
}

let generationInProgress = false;

export function menuPlanner(initialDays = 7, initialServings = 3, scope = 'household', focusProduct = null) {
  const focused = scope !== 'household';
  const family = !focused || scope === 'family_dinner';
  const title = focused ? scope : 'meal_planner';
  let range = focused ? 1 : initialDays;
  const user = S.user?.id;
  const household = S.household?.id;
  const start = localDate();
  const schoolDay = scope !== 'school_lunch' || expectedSlots([start], [], MEAL_PLANS.school_lunch).length > 0;
  const budget = h('div');
  const results = h('div', { class: 'menu-list' });
  const stockChoices = h('div', { class: 'list' });
  const stockDescription = h('p', { class: 'muted small' });
  const stockSearch = h('input', { type: 'search', placeholder: t('search'), 'aria-label': t('search'),
    oninput: () => drawStockHelp() });
  const stockHelp = h('section', { class: 'glass pad', hidden: true },
    h('h3', {}, t('planner_confirm_food')), stockDescription, stockSearch, stockChoices);
  const foodName = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  let savingStock = false;
  let confirmedShortage = false;

  function drawStockHelp() {
    if (!focusProduct) return false;
    const foods = S.products.filter(product => product.budget_category === 'food'
      || (product.budget_category === 'stock_up' && product.tax_category === 'food'));
    const catalog = catalogFor(foods, S.inventory, start, getLang(),
      S.items.filter(item => item.product_id !== focusProduct.id));
    const lowVariety = catalog.length < 2;
    const dinnerApproved = S.meals.some(meal => meal.meal_date === start && meal.slot === 'dinner' && meal.approved_at);
    stockHelp.hidden = dinnerApproved || (!lowVariety && !confirmedShortage);
    if (stockHelp.hidden) return false;

    stockDescription.textContent = t(lowVariety ? 'planner_need_companion' : 'planner_more_food');
    const known = new Set(catalog.map(food => food.key));
    const search = foodName(stockSearch.value.trim());
    const options = foods.filter(product => {
      const row = D.invFor(product.id);
      return product.id !== focusProduct.id && !known.has('p:' + product.id)
        && (!row?.expires_on || row.expires_on >= start) && foodName(product.name).includes(search);
    }).slice(0, 6);
    stockChoices.replaceChildren(...(options.length ? options.map(product =>
      h('button', { class: 'row', disabled: savingStock, onclick: async () => {
        if (savingStock || !belongs(user, household)) return;
        const row = D.invFor(product.id);
        if (row?.expires_on && row.expires_on < start) return;
        const amount = row?.quantity_known && Number(row.quantity) > 0 ? Number(row.quantity) : null;
        savingStock = true;
        drawStockHelp();
        try {
          await D.setInventoryQuantity(product, row, amount, row?.unit, { confirmAvailable: true });
          confirmedShortage = false;
        } catch { toast(t('error')); }
        finally { savingStock = false; draw(); }
      } }, h('span', { class: 'row-main' }, product.name), h('span', { class: 'accent' }, t('have'))))
      : [h('p', { class: 'muted small' }, t('not_found'))]));
    return lowVariety;
  }
  const photoObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      photoObserver.unobserve(entry.target);
      photoLoads.get(entry.target)?.();
    }
  }) : null;
  const status = h('p', { class: 'muted small', role: 'status', hidden: true });
  const hint = h('p', { class: 'muted small', hidden: true });
  const servings = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '12', step: '1', required: true, value: initialServings });
  function showStatus(key) {
    status.hidden = !key;
    status.textContent = key ? t(key) : '';
  }
  async function generate(days) {
    if (!belongs(user, household) || generationInProgress || !S.online || S.pending || !schoolDay
        || (family && !servings.reportValidity()) || drawStockHelp()) return;
    generationInProgress = true;
    confirmedShortage = false;
    range = days;
    draw(); showStatus('generating_menu');
    try {
      const result = await D.intelligence({
        action: 'generate', days, start, scope, servings: family ? servings.valueAsNumber : 1,
        lang: getLang(), requestId: crypto.randomUUID(),
        ...(focusProduct ? { focusProductId: focusProduct.id } : {})
      });
      if (belongs(user, household)) {
        await D.refreshMeals();
        showStatus(result.saved ? 'planner_updated' : 'planner_complete');
      }
    } catch (error) {
      confirmedShortage = error.message === 'pantry_insufficient';
      showStatus(confirmedShortage && focusProduct ? null : (statusMessages[error.message] || 'planner_unavailable'));
      if (belongs(user, household)) D.refreshMeals().catch(() => {});
    } finally {
      generationInProgress = false;
      draw();
    }
  }

  const daily = h('button', { class: focused ? 'btn primary wide' : 'btn', onclick: () => generate(1) },
    t(focusProduct ? 'cook_with_product' : focused ? 'generate_' + scope : 'generate_today'));
  const weekly = h('button', { class: 'btn primary', onclick: () => generate(7) }, t('generate_week'));
  const today = h('button', { class: 'chip', onclick: () => { range = 1; draw(); } }, t('today'));
  const week = h('button', { class: 'chip', onclick: () => { range = 7; draw(); } }, t('week'));

  function draw() {
    if (!belongs(user, household)) { s.close(); return; }
    const needsCompanion = drawStockHelp();
    daily.disabled = weekly.disabled = generationInProgress || !S.online || S.pending > 0;
    if (needsCompanion || savingStock) daily.disabled = true;
    hint.hidden = S.online && S.pending === 0;
    hint.textContent = t(S.online ? 'planner_pending' : 'planner_offline');
    if (!schoolDay) {
      daily.disabled = true;
      hint.hidden = false;
      hint.textContent = t('school_lunch_weekdays');
    }
    today.classList.toggle('on', range === 1);
    week.classList.toggle('on', range === 7);
    today.setAttribute('aria-pressed', String(range === 1));
    week.setAttribute('aria-pressed', String(range === 7));
    const dates = daysFrom(start, range);
    const spending = mealBudget();
    budget.replaceChildren(...(spending ? [spending] : []));
    const allocated = allocateMeals(S.meals.filter(meal => dates.includes(meal.meal_date)), S.products,
      S.inventory.filter(row => row.status !== 'unknown'), S.items);
    const rows = focused ? allocated.filter(meal => MEAL_PLANS[scope].includes(meal.slot)) : allocated;
    photoObserver?.disconnect();
    results.replaceChildren(...[
      replenishment(rows, start),
      ...dates.map(date => {
        const day = rows.filter(meal => meal.meal_date === date);
        const cover = day.find(meal => meal.slot === 'dinner') || day[0];
        return h('section', { class: 'group' },
          h('h3', { class: 'group-title' }, date === start ? t('today') : shortDate(date)),
          cover ? recipePhoto(cover, photoObserver) : null,
          day.length ? h('div', { class: 'glass list' }, day.map(meal =>
            h('button', { class: 'row', onclick: () => {
              s.close();
              openRecipe(meal, () => menuPlanner(range, servings.valueAsNumber || initialServings, scope, focusProduct));
            } }, h('span', { class: 'row-main' },
              h('span', { class: 'row-title' }, recipeText(meal.recipe.title)),
              h('span', { class: 'row-sub' }, t(meal.slot), ' · ', t(meal.approved_at ? 'approved' : 'draft'))))))
            : h('p', { class: 'muted small' }, t('not_planned')));
      })
    ].filter(Boolean));
  }

  let unsubscribe = () => {};
  const s = sheet(focusProduct ? focusProduct.name : t(title), [
    family ? h('label', { class: 'field' }, h('span', {}, t('family_servings')), servings) : null,
    focusProduct ? stockHelp : null, focused ? daily : h('div', { class: 'meal-buttons' }, daily, weekly), hint, status, budget,
    focused ? null : h('div', { class: 'chips' }, today, week), results
  ], { tall: true, onClose: () => { unsubscribe(); photoObserver?.disconnect(); } });
  unsubscribe = D.subscribe(draw);
  draw();
  if (S.online) D.refreshMeals().catch(() => {});
}
