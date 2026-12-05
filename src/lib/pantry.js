import { isKit } from './kits.js';
import { lineRemaining, OPEN_ORDER_STATUSES } from './reorder.js';
import { defaultLocationId, stockAt } from './stock.js';
import { normalizeUnit, roundQty } from './units.js';

export function pantryIngredient(product) {
  return product && !product.archived && !isKit(product);
}

export function validMealPlans(value) {
  if (!Array.isArray(value)) return false;
  const id = key => typeof key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key);
  const name = text => typeof text === 'string' && text.length > 0 && text.length <= 120;
  const plans = new Set();
  for (const plan of value) {
    if (!plan || !id(plan.id) || plans.has(plan.id) || !name(plan.name) || !id(plan.locationId) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(plan.neededOn) || !Number.isSafeInteger(plan.requestedAt) || plan.requestedAt <= 0 ||
        !Array.isArray(plan.lines) || !plan.lines.length || plan.lines.length > 100) return false;
    const ingredients = new Set();
    for (const line of plan.lines) {
      if (!line || !id(line.id) || ingredients.has(line.id) || !name(line.name) ||
          typeof line.unit !== 'string' || normalizeUnit(line.unit) !== line.unit ||
          !(line.qty > 0 && line.qty <= 1e9 && roundQty(line.qty, line.unit) === line.qty)) return false;
      ingredients.add(line.id);
    }
    plans.add(plan.id);
  }
  return true;
}

export function pantryAvailability(store, plan) {
  const available = store.locations.some(location => location.id === plan.locationId);
  return plan.lines.map(line => {
    const product = store.productById(line.id);
    if (!available || !pantryIngredient(product) || normalizeUnit(product.unit) !== line.unit) {
      return { ...line, product: null };
    }
    const onHand = stockAt(product, plan.locationId);
    let onOrder = 0;
    for (const order of store.orders) {
      if (!OPEN_ORDER_STATUSES.has(order.status) || (order.locationId ?? defaultLocationId(product)) !== plan.locationId) continue;
      for (const ordered of order.lines) {
        if (ordered.productId === product.id && normalizeUnit(ordered.unit) === line.unit) onOrder += lineRemaining(ordered);
      }
    }
    return { ...line, product, onHand, onOrder: roundQty(onOrder, line.unit),
      shortNow: roundQty(line.qty - onHand, line.unit), toOrder: roundQty(line.qty - onHand - onOrder, line.unit) };
  });
}
