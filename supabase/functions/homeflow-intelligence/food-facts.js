import { METRICS } from './planner.js';

export const isBarcode = code => typeof code === 'string' && /^\d{6,14}$/.test(code);

const nutrientFields = { kcal: 'energy-kcal', protein: 'proteins', carbs: 'carbohydrates', fat: 'fat' };
const quantities = { g: 'g', kg: 'kg', mg: 'g', ml: 'ml', cl: 'ml', dl: 'ml', l: 'l' };

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function imageUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://images.openfoodfacts.org' ? url.href : null;
  } catch { return null; }
}

export function foodFacts(code, result, lang) {
  const product = result?.product;
  if (result?.status !== 1 || !product) return null;
  const name = cleanText(product['product_name_' + lang] || product.product_name, 150);
  const unit = cleanText(product.product_quantity_unit, 5).toLowerCase();
  const measure = quantities[unit] || null;
  const packageBasis = ['g', 'kg'].includes(measure) ? 'g' : ['ml', 'l'].includes(measure) ? 'ml' : null;
  const servingBasis = ['g', 'ml'].includes(product.serving_quantity_unit) ? product.serving_quantity_unit : null;
  const basis = product.nutrition_data_per === 'serving' && servingBasis && packageBasis !== servingBasis
    ? servingBasis : packageBasis || servingBasis;
  const nutrients = Object.fromEntries(METRICS.map(metric => {
    const value = product.nutriments?.[nutrientFields[metric] + '_100g'];
    return [metric, basis && typeof value === 'number' && Number.isFinite(value) && value >= 0
      && value <= (metric === 'kcal' ? 1000 : 100) ? value : null];
  }));
  const packageSize = Number(product.product_quantity) * ({ mg: 0.001, cl: 10, dl: 100 }[unit] || 1);
  return {
    code, name, brand: cleanText(product.brands, 150).split(',')[0].trim(),
    label: cleanText(product.quantity, 80),
    packageSize: measure && Number.isFinite(packageSize) && packageSize > 0 && packageSize < 10000000 ? packageSize : null,
    packageUnit: measure,
    basis,
    nutrients,
    image: imageUrl(product.image_front_url || product.image_url)
  };
}
