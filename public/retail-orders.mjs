function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

const states = {
  unavailable: 'Sold out', reserved: 'Reserved', picked: 'Picked', staged: 'Staged',
  collected: 'Collected', dispatched: 'Dispatched', delivered: 'Delivered', cancelled: 'Cancelled',
};

export function installRetailOrders(studio, context, signal) {
  const title = 'Retail orders';
  const launch = node('button', title);
  launch.type = 'button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click', open, {signal});

  function open() {
    if (!context.valid() || signal.aborted || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog');
    dialog.className = 'binary-studio-staff';
    dialog.setAttribute('aria-label', title);
    const status = node('p');
    status.setAttribute('role', 'status');
    const content = node('section');
    const close = node('button', 'Close');
    close.type = 'button';
    const stop = () => dialog.close();
    close.onclick = stop;
    dialog.append(node('h2', title), status, content, close);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort', stop, {once: true});
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', stop);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    }, {once: true});

    async function run(action) {
      if (!dialog.open || content.inert || !context.valid()) return;
      content.inert = true;
      try {
        status.textContent = '';
        await action();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        content.inert = false;
      }
    }

    const call = (operation, fields = {}) => context.files.request('retail-' + operation,
      {resource: 'inventory', ...fields});

    function button(text, action) {
      const control = node('button', text);
      control.type = 'button';
      control.onclick = () => run(action);
      return control;
    }

    function choices(name, options) {
      const select = node('select');
      select.setAttribute('aria-label', name);
      for (const {id, name: text} of options) {
        const option = node('option', text);
        option.value = id;
        select.append(option);
      }
      return select;
    }

    async function publish(saved) {
      const source = {project: saved.project, revision: saved.acceptedRevision};
      const {business, products, locations} = await call('options', source);
      const product = choices('Product', products);
      const location = choices('Selling shelf', locations);
      const staging = choices('Pickup staging', locations);
      const target = crypto.randomUUID();
      content.replaceChildren(button('All retail orders', directory), node('h3', 'List a product'),
        node('p', 'Select a selling shelf and a separate staging location.'), product, location, staging,
        button('Publish listing', async () => {
          await call('publish', {...source, business, target, product: product.value,
            location: location.value, staging: staging.value});
          await directory();
        }));
    }

    async function show(order) {
      content.replaceChildren(button('All retail orders', directory), node('h3', order.item.name),
        node('p', order.channel === 'pickup' ? 'Store pickup' : 'Shipping'),
        node('p', 'Order ' + order.id), node('p', 'Quantity ' + order.quantity),
        node('p', states[order.state]));
      const history = node('ul');
      for (const event of order.events) {
        const time = new Date(event.at).toLocaleString();
        history.append(node('li', [states[event.state], time, event.worker].filter(Boolean).join(' · ')));
      }
      content.append(history);
      const transition = state => async () => show(await call('transition', {order: order.id, state}));
      if (order.worker) {
        if (order.state === 'reserved') {
          if (order.locations?.source) content.append(node('p', 'Pick from ' + order.locations.source));
          content.append(button('Mark picked', transition('picked')));
        }
        if (order.state === 'picked') {
          if (order.locations?.staging) content.append(node('p', 'Stage at ' + order.locations.staging));
          content.append(button('Mark staged', transition('staged')));
        }
        if (order.state === 'staged' && order.channel === 'pickup') {
          content.append(button('Hand to customer', transition('collected')));
        }
      }
      if ((order.customer || order.worker) && ['reserved', 'picked', 'staged'].includes(order.state)) {
        content.append(button('Cancel order', transition('cancelled')));
      }
    }

    function listingCard(listing) {
      const {item} = listing;
      const article = node('article');
      const price = new Intl.NumberFormat(undefined, {style: 'currency', currency: item.currency});
      article.append(node('h3', item.name), node('p', listing.business),
        node('p', price.format(item.price)), node('p', listing.available + ' available'));
      if (listing.canReserve && listing.available > 0) {
        const quantity = node('input');
        quantity.type = 'number';
        quantity.min = '1';
        quantity.max = String(Math.min(999, listing.available));
        quantity.value = '1';
        quantity.setAttribute('aria-label', 'Order quantity');
        const targets = {};
        const reserve = async channel => {
          if (!quantity.checkValidity()) {
            quantity.reportValidity();
            return;
          }
          const units = Number(quantity.value);
          const key = channel + ':' + units;
          targets[key] ??= crypto.randomUUID();
          await show(await call('reserve', {target: targets[key], listing: listing.id,
            channel, quantity: units}));
        };
        article.append(quantity, button('Reserve for pickup', () => reserve('pickup')),
          button('Reserve for shipping', () => reserve('shipping')));
      }
      return article;
    }

    async function directory() {
      const {listings, orders} = await call('list');
      content.replaceChildren(button('Refresh', directory));
      const saved = studio.inspect();
      if (saved.project && saved.acceptedRevision && !saved.dirty) {
        content.append(button('List a saved product', () => publish(saved)));
      }
      for (const listing of listings) content.append(listingCard(listing));
      for (const order of orders) {
        const article = node('article');
        article.append(node('h3', order.item.name), node('p', states[order.state]),
          button('Open order ' + order.id, async () => show(await call('details', {order: order.id}))));
        content.append(article);
      }
      if (!listings.length && !orders.length) content.append(node('p', 'No retail orders or listings.'));
    }
    void run(directory);
  }
}
