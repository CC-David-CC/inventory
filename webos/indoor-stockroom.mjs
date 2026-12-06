function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

export async function openIndoorStockroom(view, context, signal, target) {
  const dialog = element('dialog');
  dialog.setAttribute('aria-label', 'Indoor stockroom');
  const locations = element('nav');
  locations.setAttribute('aria-label', 'Stock locations');
  const details = element('section');
  const status = element('p', 'Opening the saved stockroom…');
  status.setAttribute('role', 'status');
  const close = element('button', 'Close');
  close.type = 'button';
  close.onclick = () => dialog.close();
  dialog.append(element('h2', 'Indoor stockroom'), status, locations, details, close);
  view.element.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  dialog.showModal();

  function button(text, action) {
    const control = element('button', text);
    control.type = 'button';
    control.onclick = action;
    return control;
  }

  try {
    const {business, stockroom, locations: ids} = target;
    const saved = await context.files.request('indoor-stockroom', {resource: 'inventory', business, stockroom, locations: ids});
    if (!dialog.open || signal.aborted || !context.valid()) return;
    status.textContent = saved.title;
    function at(location) {
      for (const item of locations.children) item.setAttribute('aria-current', String(item.dataset.place === location.id));
      details.replaceChildren(element('h3', location.name));
      if (location.note) details.append(element('p', location.note));
      if (!saved.products.length) details.append(element('p', 'No products are recorded along this route.'));
      for (const product of saved.products) details.append(button(product.name, () => {
        details.replaceChildren(element('h3', product.name),
          element('p', [product.sku, product.barcode].filter(Boolean).join(' · ')),
          element('p', `${location.name} · ${product.stock[location.id]} ${product.unit}`),
          button('Back to ' + location.name, () => at(location)));
      }));
    }
    for (const place of saved.locations) {
      const item = button(place.name, () => at(place));
      item.dataset.place = place.id;
      locations.append(item);
    }
    at(saved.locations[0]);
  } catch (error) {
    if (dialog.open && !signal.aborted) status.textContent = error.message;
  }
}
