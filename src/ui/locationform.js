import { el } from './dom.js';
import { openModal, confirmDialog } from './modal.js';
import { toast } from './toast.js';
import { store } from '../lib/store.js';
import { stockAt } from '../lib/stock.js';
import { formatQtyIn, unitLabel } from '../lib/units.js';
import { CURRENCIES } from '../lib/currencies.js';

export function openLocationForm(location = null, { onSaved } = {}) {
  const isEdit = !!location;

  const nameInput = el('input.input', { id: 'loc-name', required: true, maxLength: 120, value: location?.name || '', placeholder: 'e.g. Main warehouse' });
  const noteInput = el('input.input', { id: 'loc-note', maxLength: 200, value: location?.note || '', placeholder: 'e.g. Aisle-bin coded, A3-12' });
  const base = store.settings.currency;
  const zone = el('input.input', { id: 'loc-zone', value: location?.timeZone || '', placeholder: 'America/Los_Angeles' });
  const currency = el('select.select', { id: 'loc-currency' },
    el('option', { value: '' }, `Inventory currency (${base})`),
    CURRENCIES.map(({ code, name }) => el('option', { value: code, selected: code === location?.currency }, `${code} · ${name}`)));
  const rate = el('input.input', {
    id: 'loc-rate', type: 'number', min: '0', max: '1000000000', step: 'any',
    value: location?.rateBase === base ? location.rate : '',
  });
  const conversion = el('div.field', {}, el('label', { htmlFor: 'loc-rate' }, `Local units per 1 ${base}`), rate);
  const showConversion = () => {
    conversion.hidden = !currency.value || currency.value === base;
    rate.required = !conversion.hidden;
  };
  currency.addEventListener('change', showConversion);
  showConversion();
  const settingsError = el('p.field-error', { role: 'alert', hidden: true });
  const nameErr = el('p.field-error', { id: 'loc-name-error', hidden: true }, 'A location name is required.');
  nameInput.setAttribute('aria-describedby', nameErr.id);
  const submit = el('button.btn.btn-primary.btn-block', { type: 'submit' }, isEdit ? 'Save changes' : 'Add location');

  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      nameErr.hidden = !!name;
      nameInput.setAttribute('aria-invalid', String(!name));
      if (!name) { nameInput.focus(); return; }
      submit.disabled = true;
      try {
        const fields = { name, note: noteInput.value.trim(), timeZone: zone.value.trim(),
          currency: currency.value, rate: rate.valueAsNumber };
        if (isEdit) await store.updateLocation(location.id, fields);
        else await store.addLocation(fields);
        toast(isEdit ? 'Location saved' : 'Location added');
        modal.close();
        onSaved?.();
      } catch (err) {
        submit.disabled = false;
        settingsError.textContent = err.message || 'Couldn’t save this location.';
        settingsError.hidden = false;
      }
    },
  },
    el('div.field', {},
      el('label', { htmlFor: 'loc-name' }, 'Name', el('span', { 'aria-hidden': 'true' }, ' *')),
      nameInput, nameErr),
    el('div.field', {},
      el('label', { htmlFor: 'loc-note' }, 'Note'),
      noteInput),
    el('div.field', {}, el('label', { htmlFor: 'loc-zone' }, 'Time zone'), zone),
    el('div.field', {}, el('label', { htmlFor: 'loc-currency' }, 'Reporting currency'), currency),
    conversion,
    settingsError,
    submit,
    isEdit && el('button.btn.btn-ghost.btn-block', {
      type: 'button',
      style: { color: 'var(--danger)', marginTop: '8px' },
      onclick: async () => {
        // A count in progress froze its rows against a bucket; deleting
        // a location out from under it corrupts the apply. Asked in the
        // store's own words, rather than letting the refusal arrive as
        // a failed write reported as a connection problem.
        const blocked = store.locationDeleteBlocker(location.id);
        if (blocked) {
          toast(blocked, { icon: 'clipboard' });
          return;
        }
        const homed = store.products.filter((p) => p.locationId === location.id).length;
        /* Stock sitting here doesn't vanish, it moves to "No location" —
           a reassignment worth stating before it happens rather than
           discovering in the history afterwards. */
        const holding = store.products.filter((p) => stockAt(p, location.id) > 0);
        const units = holding.length === 1
          ? `${formatQtyIn(stockAt(holding[0], location.id), holding[0].unit)} ${unitLabel(holding[0].unit, stockAt(holding[0], location.id))} of "${holding[0].name}"`
          : `the stock of ${holding.length} products`;
        const sentences = [`"${location.name}" is removed.`];
        if (homed) {
          sentences.push(`${homed} product${homed === 1 ? ' keeps' : 's keep'} existing without a location.`);
        }
        if (holding.length) {
          sentences.push(`Whatever is on the shelf here (${units}) moves to "No location", and every move is recorded in the history.`);
        }
        if (sentences.length === 1) sentences.push('This cannot be undone.');
        const ok = await confirmDialog({
          title: 'Delete location?',
          message: sentences.join(' '),
        });
        if (!ok) return;
        try {
          await store.deleteLocation(location.id);
          toast('Location deleted', { icon: 'trash' });
          modal.close();
          onSaved?.();
        } catch (err) {
          console.error(err);
          toast('Couldn’t delete. Check your connection', { icon: 'wifiOff' });
        }
      },
    }, 'Delete location')
  );

  /* Unsaved typing must survive a mistap on the scrim. */
  const formValues = () => JSON.stringify([nameInput.value, noteInput.value, zone.value, currency.value, rate.value]);
  const opened = formValues();

  const modal = openModal({
    title: isEdit ? 'Edit location' : 'New location',
    content: form,
    unsaved: () => formValues() !== opened,
  });
}
