import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateMeals, catalogFor, daysFrom, expectedSlots, recipeNutrition, requestedMeals, validateRecipes
} from '../supabase/functions/homeflow-intelligence/planner.js';
import { foodFacts } from '../supabase/functions/homeflow-intelligence/food-facts.js';

const monday = '2026-11-30';
const tuesday = '2026-12-01';
const tomato = { id: 'tomato', name: 'Tomate rojo crudo' };
const fresh = { product_id: tomato.id, status: 'available', quantity_known: true, quantity: 0.2, unit: 'kg' };

test('seven dates include two separate lunchboxes on each weekday', () => {
  const wanted = expectedSlots(daysFrom(monday, 7));
  assert.equal(wanted.length, 31);
  assert.equal(wanted.filter(meal => meal.slot.startsWith('lunchbox')).length, 10);
  assert.equal(expectedSlots([monday], [{ meal_date: monday, slot: 'dinner' }]).length, 4);
  assert.throws(() => daysFrom('2026-02-30', 7), /invalid_date/);
});

test('the home routine keeps optional work lunch separate from school lunches and dinner', () => {
  const routine = requestedMeals([monday], [], 'household', 5);
  assert.deepEqual(routine.map(({ slot, servings }) => [slot, servings]), [
    ['breakfast', 1], ['lunchbox_1', 1], ['lunchbox_2', 1], ['dinner', 5]
  ]);
  assert.deepEqual(requestedMeals([monday], [], 'work_lunch', 5), [
    { meal_date: monday, slot: 'lunch', servings: 1 }
  ]);
  assert.deepEqual(requestedMeals([monday], [], 'family_dinner', 5), [
    { meal_date: monday, slot: 'dinner', servings: 5 }
  ]);
  assert.deepEqual(requestedMeals(['2026-12-05'], [], 'school_lunch', 5), []);
  assert.deepEqual(requestedMeals([monday], [{meal_date: monday, slot: 'dinner'}], 'family_dinner', 5), []);
});

test('a recipe uses known keys and compatible, bounded quantities', () => {
  const inventory = [{ ...fresh, expires_on: monday }];
  const catalog = catalogFor([tomato], inventory, monday, 'es');
  const wanted = [{ meal_date: monday, slot: 'dinner' }];
  const base = { ...wanted[0], title: 'Tomate y pepino', steps: ['Lavar y cortar.'] };
  const ingredients = [{ key: 'p:tomato', unit: 'g', amount: 150 }, { key: 'u:168409', unit: 'g', amount: 100 }];
  const valid = validateRecipes({ meals: [{ ...base, ingredients }] }, wanted, catalog, [tomato], 3);
  assert.equal(valid[0].recipe.nutrition.values.kcal.covered, 2);
  assert.equal(valid[0].recipe.nutrition.sources.length, 2);
  const [personal] = requestedMeals([monday], [], 'work_lunch', 3);
  const work = validateRecipes({ meals: [{ ...base, ...personal, ingredients }] }, [personal], catalog, [tomato], 3);
  assert.equal(work[0].recipe.servings, 1);
  assert.ok(work[0].recipe.nutrition.values.kcal.value > valid[0].recipe.nutrition.values.kcal.value);
  for (const change of [{ key: 'invented' }, { unit: 'ml' }, { amount: -50 }, { amount: 80000 }]) {
    const bad = { ...base, ingredients: [{ ...ingredients[0], ...change }, ingredients[1]] };
    assert.throws(() => validateRecipes({ meals: [bad] }, wanted, catalog, [tomato], 3), /invalid_menu/);
  }
});

test('stock is consumed once by plan date and uncertainty is separate from measured shortage', () => {
  const unknown = { ...fresh, quantity_known: false, quantity: null, expires_on: tuesday };
  const frozen = { ...fresh, quantity: 0.1, expires_on: tuesday };
  const dates = [monday, tuesday];
  const needs = dates.map((meal_date, index) => ({ meal_date, slot: 'dinner', recipe: {
    ingredients: [{ key: 'p:tomato', unit: 'g', amount: index === 0 ? 250 : 100, label: tomato.name }]
  } }));
  const allocations = allocateMeals(needs, [tomato], [{ ...fresh, expires_on: monday }, unknown, frozen]);
  assert.deepEqual(allocations.map(meal => [meal.needs[0].remaining, meal.needs[0].uncertain]), [[0, false], [50, true]]);
  const noUnknown = allocateMeals(needs, [tomato], [{ ...fresh, expires_on: monday }]);
  assert.deepEqual(noUnknown.map(meal => [meal.needs[0].remaining, meal.needs[0].uncertain]), [[50, false], [100, false]]);
});

test('the home catalog excludes unlisted foods and spends planned quantities only once', () => {
  const beans = { id: 'beans', name: 'Frijoles', package_size: 200, package_unit: 'g' };
  const salmon = { id: 'salmon', name: 'Salmón', package_size: 500, package_unit: 'g' };
  const yogurt = { id: 'yogurt', name: 'Yogur' };
  const list = [
    { product_id: beans.id, quantity: 1, status: 'needed' },
    { product_id: salmon.id, quantity: 1, status: 'skipped' },
    { product_id: yogurt.id, quantity: 1, status: 'in_cart' }
  ];
  const lastDay = '2026-12-02';
  const products = [tomato, beans, salmon, yogurt];
  const catalog = catalogFor(products, [fresh], monday, 'es', list);
  assert.deepEqual(new Set(catalog.map(entry => entry.key)), new Set(['p:tomato', 'p:beans', 'p:yogurt']));
  assert.deepEqual(catalog.find(entry => entry.key === 'p:beans').pending_purchase, { amount: 200, unit: 'g' });
  const draft = (meal_date, product, amount) => ({ meal_date, slot: 'dinner',
    recipe: { ingredients: [{ key: 'p:' + product.id, label: product.name, amount, unit: 'g' }] } });
  const plan = [draft(monday, beans, 150), draft(tuesday, beans, 100), draft(lastDay, yogurt, 100)];
  const [first, second, third] = allocateMeals(plan, products, [fresh], list).map(row => row.needs[0]);
  assert.deepEqual([first.fromList, first.remaining, second.fromList, second.remaining], [150, 0, 50, 50]);
  assert.equal(second.uncertain, false);
  assert.equal(third.listedQuantityUnknown, true);
  assert.equal(third.uncertain, true);
});

test('partial nutrition never treats missing numbers as zero', () => {
  const key = 'p:unlabelled';
  const nutrition = recipeNutrition([
    { key, amount: 50, unit: 'g' },
    { key: 'u:168409', amount: 100, unit: 'g' }
  ], [{ id: 'unlabelled', name: 'Unknown isolated product' }], 2);
  assert.deepEqual(nutrition.values.kcal, { covered: 1, value: 7.5 });
  const missing = recipeNutrition([{ key, amount: 50, unit: 'g' }], [], 1);
  assert.deepEqual(missing.values.kcal, { covered: 0, value: null });
});

test('Open Food Facts keeps available label fields and rejects missing or unknown evidence', () => {
  const p = { product_name: 'Fixture', product_quantity: 400, product_quantity_unit: 'g',
    nutrition_data_per: '100g', nutriments: { 'energy-kcal_100g': 0, fat_100g: 1.2 },
    image_front_url: 'https://images.openfoodfacts.org/label.jpg' };
  const result = foodFacts('12345670', { status: 1, product: p }, 'es');
  assert.equal(result.packageSize, 400);
  assert.equal(result.basis, 'g');
  assert.equal(result.nutrients.kcal, 0);
  assert.equal(result.nutrients.protein, null);
  assert.equal(result.image, p.image_front_url);
  assert.equal(foodFacts('12345670', { status: 0 }, 'es'), null);
  const noBasis = foodFacts('12345670', { status: 1, product: {
    nutriments: p.nutriments, image_front_url: 'https://external.invalid/label.jpg'
  } }, 'es');
  assert.equal(noBasis.nutrients.kcal, null);
  assert.equal(noBasis.image, null);
});

test('a package label uses its stated serving weight; unknown serving weight stays out of recipe totals', () => {
  const item = { id: 'label', name: 'Household label food', nutrition_label: {
    basis: 'g', amount: 30, nutrients: { kcal: 90, protein: 0, carbs: 6, fat: null }
  } };
  const line = { key: 'p:label', label: item.name, amount: 120, unit: 'g' };
  const nutrition = recipeNutrition([line], [item], 2);
  assert.deepEqual(nutrition.values.kcal, { covered: 1, value: 180 });
  assert.deepEqual(nutrition.values.protein, { covered: 1, value: 0 });
  assert.deepEqual(nutrition.values.fat, { covered: 0, value: null });
  assert.deepEqual(nutrition.sources, [{ type: 'label', id: line.key, description: item.name }]);
  item.nutrition_label = { ...item.nutrition_label, basis: 'serving', amount: null };
  assert.deepEqual(recipeNutrition([line], [item], 2).values.kcal, { covered: 0, value: null });
});

test('inventory and recipe validation keep flank and ribeye separate', () => {
  const flank = { id: 'flank', name: 'Flank steak', package_size: 500, package_unit: 'g' };
  const ribeye = { id: 'ribeye', name: 'Ribeye' };
  const stock = [
    { product_id: flank.id, status: 'available', quantity_known: true, quantity: 0.6, unit: 'lb' },
    { product_id: ribeye.id, status: 'available', quantity_known: true, quantity: 400, unit: 'g' }
  ];
  const products = [flank, ribeye, tomato];
  const catalog = catalogFor(products, [...stock, fresh], monday, 'es', []);
  assert.deepEqual(catalog.map(({ key, label }) => [key, label]), [
    ['p:flank', 'Flank steak'], ['p:ribeye', 'Ribeye'], ['p:tomato', 'Tomate rojo crudo']
  ]);
  const wanted = requestedMeals([monday], [], 'family_dinner', 3);
  const meals = validateRecipes({ meals: [{ ...wanted[0], title: 'Flank con tomate', steps: ['Cocinar.'], ingredients: [
    { key: 'p:flank', amount: 350, unit: 'g' }, { key: 'p:tomato', amount: 100, unit: 'g' }
  ] }] }, wanted, catalog, products, 3);
  const [meal] = allocateMeals(meals, products, [...stock, fresh]);
  assert.equal(meal.needs[0].productId, flank.id);
  assert.equal(meal.needs[0].remaining, 77.845);
});
