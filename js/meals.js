import { h, sheet, toast } from './ui.js';
import { getLang, shortDate, t } from './i18n.js';
import * as D from './store.js';
import { allocateMeals, daysFrom, localDate, METRICS } from '../supabase/functions/homeflow-intelligence/planner.js';

const { S } = D;
const quantity = ({ amount, unit }) => `${new Intl.NumberFormat(getLang(), { maximumFractionDigits: 3 }).format(amount)} ${t('unit_' + unit)}`;
const portions = servings => `${servings} ${t('servings')}`;
const belongs = (user, household) => S.user?.id === user && S.household?.id === household;
const statusMessages = {
  credits_inactive: 'planner_credits', credits_limit: 'planner_credits', provider_credit: 'planner_credits',
  duplicate: 'planner_busy', busy: 'planner_busy', rate_limit: 'planner_rate',
  server_config: 'planner_not_ready', database_unavailable: 'planner_not_ready', invalid_menu: 'planner_invalid'
};

export function todayMeals(slots) {
  return S.meals.filter(meal => meal.meal_date === localDate() && slots.includes(meal.slot))
    .sort((a, b) => slots.indexOf(a.slot) - slots.indexOf(b.slot));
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

function recipeContent(recipe, needs = []) {
  return [
    h('p', {}, portions(recipe.servings)),
    h('h3', {}, t('ingredients')),
    h('ul', {}, recipe.ingredients.map((ingredient, index) => {
      const need = needs[index];
      return h('li', {}, `${quantity(ingredient)} · ${ingredient.label}`, need?.remaining
        ? h('small', { class: 'recipe-need' }, t(need.uncertain ? 'verify_stock' : 'buy_missing'),
          ' · ', quantity({ amount: need.remaining, unit: need.unit })) : null);
    })),
    h('h3', {}, t('steps')),
    h('ol', {}, recipe.steps.map(step => h('li', {}, step))),
    nutrition(recipe)
  ];
}

function printRecipe(meal) {
  document.getElementById('recipe-print')?.remove();
  const print = h('article', { id: 'recipe-print' },
    h('p', {}, 'HomeFlow · ' + shortDate(meal.meal_date) + ' · ' + t(meal.slot)),
    h('h1', {}, meal.recipe.title), recipeContent(meal.recipe));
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
  const s = sheet(meal.recipe.title, [
    h('p', { class: 'eyebrow' }, shortDate(meal.meal_date), ' · ', t(meal.slot), ' · ', t(meal.approved_at ? 'approved' : 'draft')),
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
      const key = [item.productId || item.key, item.unit, item.uncertain].join(':');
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
          `${quantity(item)} · ${item.label}`, item.uncertain ? h('small', { class: 'recipe-need' }, t('verify_stock')) : null)))))) : null;
  }
  return rows.length ? h('section', { class: 'glass pad' },
    byDate.size ? [
      group([...byDate].filter(([date]) => date === today), 'buy_today'),
      group([...byDate].filter(([date]) => date > today), 'buy_later')
    ] : h('p', { class: 'muted small' }, t('no_shortages'))) : null;
}

let generationInProgress = false;

export function menuPlanner(initialDays = 7, initialServings = 3) {
  let range = initialDays;
  const user = S.user?.id;
  const household = S.household?.id;
  const start = localDate();
  const results = h('div', { class: 'menu-list' });
  const status = h('p', { class: 'muted small', role: 'status', hidden: true });
  const hint = h('p', { class: 'muted small', hidden: true });
  const servings = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '12', step: '1', required: true, value: initialServings });
  function showStatus(key) {
    status.hidden = !key;
    status.textContent = key ? t(key) : '';
  }
  async function generate(days) {
    if (generationInProgress || !S.online || S.pending || !servings.reportValidity() || !belongs(user, household)) return;
    generationInProgress = true;
    range = days;
    draw(); showStatus('generating_menu');
    try {
      const result = await D.intelligence({
        action: 'generate', days, start, servings: servings.valueAsNumber, lang: getLang(), requestId: crypto.randomUUID()
      });
      if (belongs(user, household)) {
        await D.refreshMeals();
        showStatus(result.saved ? 'planner_updated' : 'planner_complete');
      }
    } catch (error) {
      showStatus(statusMessages[error.message] || 'planner_unavailable');
      if (belongs(user, household)) D.refreshMeals().catch(() => {});
    } finally {
      generationInProgress = false;
      draw();
    }
  }

  const daily = h('button', { class: 'btn', onclick: () => generate(1) }, t('generate_today'));
  const weekly = h('button', { class: 'btn primary', onclick: () => generate(7) }, t('generate_week'));
  const today = h('button', { class: 'chip', onclick: () => { range = 1; draw(); } }, t('today'));
  const week = h('button', { class: 'chip', onclick: () => { range = 7; draw(); } }, t('week'));

  function draw() {
    if (!belongs(user, household)) { s.close(); return; }
    daily.disabled = weekly.disabled = generationInProgress || !S.online || S.pending > 0;
    hint.hidden = S.online && S.pending === 0;
    hint.textContent = t(S.online ? 'planner_pending' : 'planner_offline');
    today.classList.toggle('on', range === 1);
    week.classList.toggle('on', range === 7);
    today.setAttribute('aria-pressed', String(range === 1));
    week.setAttribute('aria-pressed', String(range === 7));
    const dates = daysFrom(start, range);
    const rows = allocateMeals(S.meals.filter(meal => dates.includes(meal.meal_date)), S.products, S.inventory);
    results.replaceChildren(...[
      replenishment(rows, start),
      ...dates.map(date => {
        const day = rows.filter(meal => meal.meal_date === date);
        return h('section', { class: 'group' },
          h('h3', { class: 'group-title' }, date === start ? t('today') : shortDate(date)),
          day.length ? h('div', { class: 'glass list' }, day.map(meal =>
            h('button', { class: 'row', onclick: () => {
              s.close();
              openRecipe(meal, () => menuPlanner(range, servings.valueAsNumber || initialServings));
            } }, h('span', { class: 'row-main' },
              h('span', { class: 'row-title' }, meal.recipe.title),
              h('span', { class: 'row-sub' }, t(meal.slot), ' · ', t(meal.approved_at ? 'approved' : 'draft'))))))
            : h('p', { class: 'muted small' }, t('not_planned')));
      })
    ].filter(Boolean));
  }

  let unsubscribe = () => {};
  const s = sheet(t('meal_planner'), [
    h('label', { class: 'field' }, h('span', {}, t('family_servings')), servings),
    h('div', { class: 'meal-buttons' }, daily, weekly), hint, status,
    h('div', { class: 'chips' }, today, week), results
  ], { tall: true, onClose: () => unsubscribe() });
  unsubscribe = D.subscribe(draw);
  draw();
  if (S.online) D.refreshMeals().catch(() => {});
}
