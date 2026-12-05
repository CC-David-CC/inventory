import { el } from '../ui/dom.js';
import { store } from '../lib/store.js';
import { estateMovements, estateTargets } from '../lib/estate-work.js';
import { kitMode } from '../lib/kits.js';
import { qtyWithUnit } from '../lib/units.js';
import { dateStamp } from '../lib/util.js';

const field = (name, input) => el('label.stack', {}, el('span.small', {}, name), input);
const text = attrs => el('input.input', { type: 'text', required: true, ...attrs });
const select = (choices, attrs) => el('select.input', { required: true, ...attrs },
  choices.map(([value, name]) => el('option', {value}, name)));
const press = (label, onclick) => el('button.btn.btn-secondary', { type: 'button', onclick }, label);
const group = (...children) => el('div.row.row-stacks', { style: { justifyContent: 'flex-start' } }, children);

export function estateWorkView() {
  const root = el('div.main-inner');
  const listing = el('div');
  const notice = el('p.small', {role: 'status'});
  const form = el('form.card');
  const name = text({maxLength: 120});
  const estate = text({maxLength: 160, spellcheck: false});
  const target = text({maxLength: 160, spellcheck: false});
  const type = select(Object.entries(estateTargets), {'aria-label': 'Work target type'});
  const workDay = el('input.input', { type: 'date', defaultValue: dateStamp(), required: true });
  const minutes = el('input.input', { type: 'number', min: 0, max: 999999999, step: 1, required: true });
  const propertyRevision = text({ maxLength: 55, spellcheck: false });
  const assetRevision = text({ maxLength: 55, spellcheck: false });
  const visitRevision = text({ maxLength: 55, spellcheck: false });
  const assetField = field('Asset Register project revision', assetRevision);
  const rows = el('div');
  const lines = [];
  const place = select([['','Choose a location'], ...store.locations.map(({id,name}) => [id,name])],
    {'aria-label': 'Inventory location'});
  const products = store.products.filter(item => !item.archived && kitMode(item) !== 'sell');
  const add = press('Add stock movement', addLine);
  const submit = el('button.btn.btn-primary', { type: 'submit', disabled: !store.locations.length }, 'Record estate work');
  const parcelFilter = el('input.input', { type: 'search', placeholder: 'Parcel, target or work', 'aria-label': 'Search estate work' });
  let alive = true, request = 0, saved = [];

  function showAsset() {
    assetField.hidden = type.value !== 'asset';
    assetRevision.disabled = assetField.hidden;
  }
  type.addEventListener('change', showAsset);
  showAsset();

  function addLine() {
    const movement = select(Object.entries(estateMovements), {'aria-label': 'Movement type'});
    const product = select([['','Choose an item'], ...products.map(({id,name,unit}) => [id, name+' · '+unit])],
      {'aria-label': 'Stock item'});
    const qty = el('input.input', {type: 'number', min: 0.001, step: 'any', required: true, 'aria-label': 'Quantity'});
    const line = {movement, product, qty};
    const row = group(field('Movement type', movement), field('Stock item', product), field('Quantity', qty),
      press('Remove movement', () => {
        lines.splice(lines.indexOf(line),1);
        row.remove();
        add.disabled = false;
      }));
    lines.push(line);
    add.disabled = lines.length >= 100;
    rows.append(row);
  }
  add.disabled = !products.length;

  form.append(el('h2', {}, 'Record work against an estate'),
    group(field('Work performed', name), field('Work date', workDay), field('Actual labor minutes', minutes)),
    group(field('Parcel reference', estate), field('Work target type', type), field('Space reference or asset serial', target)),
    group(field('Property Management project revision', propertyRevision), assetField, field('Completed visit revision', visitRevision)),
    field('Inventory location', place), rows, group(add,submit), notice);
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const recorded = await store.recordEstateWork({
        name: name.value, parcel: estate.value, targetKind: type.value, target: target.value, day: workDay.value,
        minutes: minutes.valueAsNumber, propertyRevision: propertyRevision.value, assetRevision: assetRevision.value,
        visitRevision: visitRevision.value, locationId:place.value,
        lines: lines.map(line => ({ movement:line.movement.value, productId:line.product.value, qty:line.qty.valueAsNumber })),
      });
      form.reset();
      rows.replaceChildren();
      lines.length = 0;
      add.disabled = !products.length;
      showAsset();
      notice.textContent = 'Recorded '+recorded.name+'.';
    } catch (error) {
      notice.textContent = error.message;
    } finally { submit.disabled = false; }
  };

  function render() {
    const term = parcelFilter.value.trim().toLowerCase();
    const shown = saved.filter(({name,work}) => [name, work.parcel, work.target].some(value => value.toLowerCase().includes(term)));
    listing.replaceChildren(...shown.map(({name,work,lines,locationName}) => el('article.card.estate-work',
      {'aria-label': name}, el('h3', {}, name),
      el('p', {}, work.parcel+' · '+estateTargets[work.targetKind]+' '+work.target+' · '+work.day),
      el('p', {}, work.minutes+' minutes of labor · '+locationName),
      el('dl', {},
        el('dt', {}, 'Property Management revision'), el('dd', {}, work.propertyRevision),
        work.assetRevision && [el('dt', {}, 'Asset Register revision'),el('dd', {}, work.assetRevision)],
        el('dt', {}, 'Completed visit revision'), el('dd', {}, work.visitRevision)),
      lines.length ? el('ul', {}, lines.map(line => el('li', {}, estateMovements[line.estateMovement]+': '+line.name+' · '+
        qtyWithUnit(Math.abs(line.delta), line.unit)))) : el('p', {}, 'No stock movements'))));
    if (!shown.length) listing.append(el('p', {}, term ? 'No matching work.' : 'No estate work recorded.'));
  }

  async function refresh() {
    const version = ++request;
    try {
      const loaded = await store.loadEstateWork();
      if (!alive || version !== request) return;
      saved = loaded;
      render();
    } catch (error) {
      if (alive && version === request) listing.replaceChildren(el('p', {}, error.message));
    }
  }

  parcelFilter.addEventListener('input', render);
  store.addEventListener('change', refresh);
  root.append(form, el('div.view-head', {}, el('h2', {}, 'Work history'), parcelFilter), listing);
  root.destroy = () => { alive = false; store.removeEventListener('change', refresh); };
  refresh();
  return root;
}
