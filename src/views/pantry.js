import { clear, el } from '../ui/dom.js';
import { confirmDialog } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { store } from '../lib/store.js';
import { pantryAvailability, pantryIngredient } from '../lib/pantry.js';
import { sourceFor } from '../lib/sources.js';
import { qtyWithUnit } from '../lib/units.js';
import { dateStamp, formatMoney } from '../lib/util.js';

export function pantryView() {
  const root = el('div.main-inner');
  const plans = el('div');
  const request = el('form.card');
  const name = el('input.input', { required: true, maxLength: 120 });
  const day = el('input.input', { type: 'date', required: true, value: dateStamp() });
  const pantry = el('select.input', { required: true, 'aria-label': 'Pantry location' },
    el('option', { value: '' }, 'Choose a pantry'),
    store.locations.map(location => el('option', { value: location.id }, location.name)));
  const fields = el('div');
  const ingredients = [];
  const products = store.products.filter(pantryIngredient).sort((a, b) => a.name.localeCompare(b.name));
  const status = el('p.small', { role: 'status' });
  const field = (label, input) => el('label.stack', {}, el('span.small', {}, label), input);
  const add = el('button.btn.btn-secondary', { type: 'button', onclick: () => addIngredient() }, 'Add ingredient');
  const submit = el('button.btn.btn-primary', { type: 'submit', disabled: !products.length || !store.locations.length }, 'Request supplies');

  function addIngredient() {
    const product = el('select.input', { required: true, 'aria-label': 'Ingredient' },
      el('option', { value: '' }, 'Choose an ingredient'),
      products.map(item => el('option', { value: item.id }, item.name)));
    const quantity = el('input.input', { type: 'number', min: 0.001, step: 'any', required: true, 'aria-label': 'Quantity needed' });
    const control = { product, quantity };
    const remove = el('button.btn.btn-secondary', { type: 'button', onclick: () => {
      ingredients.splice(ingredients.indexOf(control), 1);
      row.remove();
      add.disabled = false;
      if (!ingredients.length) addIngredient();
    } }, 'Remove ingredient');
    const row = el('div.row.row-stacks', { style: { justifyContent: 'flex-start', alignItems: 'end' } },
      field('Ingredient', product), field('Quantity needed', quantity), remove);
    ingredients.push(control);
    add.disabled = ingredients.length >= 100;
    fields.append(row);
  }

  addIngredient();
  request.append(el('h2', {}, 'Request supplies for a meal'),
    el('div.row.row-stacks', { style: { justifyContent: 'flex-start' } },
      field('Meal name', name), field('Needed on', day), field('Pantry location', pantry)),
    fields, el('div.row.row-stacks', {}, add, submit), status);
  if (!store.locations.length || !products.length) {
    request.append(el('p', {}, 'Add a pantry in Locations and ingredients in Products to request supplies.'));
  }
  request.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const plan = await store.requestMealSupplies({ name: name.value, neededOn: day.value, locationId: pantry.value,
        lines: ingredients.map(line => ({ productId: line.product.value, qty: line.quantity.valueAsNumber })) });
      status.textContent = 'Supplies requested for ' + plan.name + '.';
      name.value = '';
      ingredients.length = 0;
      fields.replaceChildren();
      addIngredient();
    } catch (error) {
      status.textContent = error.message;
    } finally { submit.disabled = false; }
  };

  function planCard(plan) {
    const rows = pantryAvailability(store, plan);
    const card = el('article.card.pantry-plan', {},
      el('h3', {}, plan.name),
      el('p.small', {}, store.locationName(plan.locationId) + ' · ' + plan.neededOn));
    const amounts = row => row.product ? [row.qty, row.onHand, row.onOrder, row.toOrder].map(n => qtyWithUnit(n, row.unit)) :
      [qtyWithUnit(row.qty, row.unit), 'Unavailable', '—', '—'];
    card.append(el('div.table-wrap', {}, el('table.table.compact', { 'aria-label': plan.name + ' pantry quantities' },
      el('thead', {}, el('tr', {}, ['Ingredient', 'Needed', 'On hand', 'On order', 'Still to buy'].map(col => el('th', { scope: 'col' }, col)))),
      el('tbody', {}, rows.map(row => el('tr', {}, el('th', { scope: 'row' }, row.name), amounts(row).map(n => el('td', {}, n))))))));
    if (rows.some(row => !row.product)) {
      card.append(el('p', {}, 'An ingredient or pantry is unavailable. Review the current products and location.'));
    } else if (rows.some(row => row.toOrder > 0)) {
      card.append(el('p', {}, 'Supplies still need ordering.'));
    } else if (rows.some(row => row.shortNow > 0)) {
      card.append(el('p', {}, 'Wait for the outstanding delivery before preparing this meal.'));
    } else card.append(el('p', {}, 'The pantry has enough to prepare this meal.'));

    const suppliers = new Set(rows.filter(row => row.toOrder > 0).map(row => row.product.supplierId));
    for (const id of suppliers) {
      const supplier = store.supplierById(id);
      if (!supplier) {
        card.append(el('p', {}, 'Set a supplier in Products for ingredients that still need ordering.'));
        continue;
      }
      const needed = rows.filter(row => row.toOrder > 0 && row.product.supplierId === id);
      const lines = needed.map(row => ({ productId: row.id, qty: row.toOrder }));
      const details = needed.map(row => {
        const price = sourceFor(row.product, id)?.price;
        return qtyWithUnit(row.toOrder, row.unit) + ' ' + row.name +
          (price == null ? '' : ' at ' + formatMoney(price, store.settings.currency) + ' per ' + row.unit);
      });
      const order = el('button.btn.btn-secondary', { type: 'button', onclick: async () => {
        order.disabled = true;
        try {
          const accepted = await confirmDialog({ title: 'Order from ' + supplier.name, message: details.join('\n'),
            confirmLabel: 'Place order', danger: false });
          if (!accepted) return;
          const placed = await store.placeMealOrder(plan.id, id, lines);
          toast(placed.reference + ' recorded in Reorder.');
        } catch (error) { toast(error.message); }
        finally { order.disabled = false; }
      } }, 'Review order from ' + supplier.name);
      card.append(order);
    }
    const orders = store.orders.filter(order => order.mealPlanId === plan.id);
    if (orders.length) {
      card.append(el('ul', {}, orders.map(order => el('li', {}, order.reference + ' · ' + order.supplierName))),
        el('a.btn.btn-secondary', { href: '#/reorder' }, 'Open purchase orders'));
    }
    return card;
  }

  function refresh() {
    clear(plans);
    for (const plan of store.mealPlans) plans.append(planCard(plan));
  }
  store.addEventListener('change', refresh);
  root.destroy = () => store.removeEventListener('change', refresh);
  root.append(el('div.view-head', {}, el('h1.view-title', {}, 'Pantry')), request, plans);
  refresh();
  return root;
}
