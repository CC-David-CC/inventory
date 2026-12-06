const title = 'Branch replenishment';

function node(tag,text) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  return element;
}

function field(text,input) {
  const element = node('label',text);
  element.className = 'staff-field';
  element.append(input);
  return element;
}

function options(rows, text) {
  const select = node('select');
  select.required = true;
  select.add(new Option('Choose an option',''));
  rows.forEach((row,index) => select.add(new Option(text(row),String(index))));
  if (rows.length === 1) select.selectedIndex = 1;
  return select;
}

function number(min,step,value,max) {
  const input = node('input');
  input.type = 'number';
  input.required = true;
  input.min = min;
  input.step = step;
  input.value = value;
  if (max !== undefined) input.max = max;
  return input;
}

function facts(rows) {
  const list = node('dl');
  for (const [label,value] of rows) list.append(node('dt',label),node('dd',value));
  return list;
}

function forecastFacts(review) {
  return facts([
    ['Destination',review.destination],['Local units sold',review.sold],['Days measured',review.days],
    ['Units per day',review.rate ?? 'Insufficient history'],['Stock on hand',review.onHand],
    ['Orders due by delivery',review.dueBy],['Later or undated',review.dueLater],
    ['Outstanding units',review.outstanding],['Lead time',review.leadDays + ' days'],
    ['Safety cover',review.safetyDays + ' days'],['Target stock',review.target],
    ['Suggested purchase',review.suggested],['Supplier pack',review.pack],
  ]);
}

function amount(price,currency) {
  return currency+' '+Number(price).toFixed(2);
}

export function installReplenishment(studio, host, context, signal) {
  const launch = node('button',title);
  launch.type = 'button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click',open,{signal});

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog'), header = node('header'), top = node('div'), body = node('section');
    const close = node('button','Close'), status = node('p');
    dialog.className = 'binary-studio-staff';
    dialog.setAttribute('aria-label',title);
    status.setAttribute('role','status');
    close.type = 'button';
    const end = () => dialog.close();
    close.onclick = end;
    top.append(node('h2',title),close);
    header.append(top,status);
    dialog.append(header,body);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort',end,{once:true});
    dialog.addEventListener('close',() => {
      signal.removeEventListener('abort',end);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    },{once:true});

    const targets = new Map();
    function current() {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Replenishment closed.','AbortError');
    }
    async function request(operation, values={}) {
      current();
      const result = await context.files.request(operation,{resource:'inventory',...values});
      current();
      return result;
    }
    function call(operation,values) {
      return request('replenish-'+operation,values);
    }
    function signed(operation, values) {
      const key = JSON.stringify([operation,values]);
      if (!targets.has(key)) targets.set(key,crypto.randomUUID());
      return call(operation,{...values,target:targets.get(key)});
    }
    async function run(action) {
      if (body.inert || !dialog.open) return;
      status.textContent = '';
      body.inert = true;
      try { status.textContent = (await action()) ?? ''; }
      catch (error) {
        if (dialog.open && error.name !== 'AbortError') status.textContent = error.message;
      } finally { body.inert = false; }
    }
    function button(label, action) {
      const control = node('button',label);
      control.type = 'button';
      control.onclick = () => run(action);
      return control;
    }
    function form(label, fields, action) {
      const element = node('form'), submit = node('button',label);
      submit.type = 'submit';
      element.append(...fields,submit);
      element.onsubmit = event => { event.preventDefault(); void run(action); };
      return element;
    }
    function back() {
      return button('All purchase orders',directory);
    }

    async function directory() {
      const data = await call('list');
      body.replaceChildren();
      if (data.businesses.length) body.append(button('Plan a branch purchase',() => chooseBook(data.businesses)));
      if (!data.purchases.length) body.append(node('p','No addressed purchase orders.'));
      for (const order of data.purchases) {
        const card = node('article');
        card.append(node('h3',order.reference),node('p',order.name+' · '+order.destination),
          node('p',order.confirmed ? 'Supplier confirmed' : 'Awaiting supplier confirmation'),
          button('Open purchase order',() => details(order.id)));
        body.append(card);
      }
    }

    async function chooseBook(businesses) {
      const books = [];
      let after = null;
      do {
        const result = await request('project-list',{after});
        books.push(...result.projects);
        after = result.next;
      } while (after);
      body.replaceChildren(back(),node('h3','Select the stockroom'));
      if (!books.length) {
        body.append(node('p','Save the business stockroom first.'));
        return;
      }
      const team = options(businesses,r => r.name), book = options(books,r => r.title);
      const active = books.findIndex(row => row.id === studio.inspect().project);
      if (active >= 0) book.value = String(active);
      body.append(form('Choose stockroom',[field('Buying business',team),field('Saved stockroom',book)],() => {
        const saved = books[book.value];
        return chooser({business:businesses[team.value].id,project:saved.id,revision:saved.acceptedRevision});
      }));
    }

    async function chooser(source) {
      const data = await call('options',source);
      const items = data.items.filter(item => item.vendors.length);
      body.replaceChildren(back(),node('h3','Choose the destination and merchandise'));
      if (!data.locations.length || !items.length) {
        body.append(node('p','Save a stock location and a product with a supplier first.'));
        return;
      }
      const location = options(data.locations,r => r.name), product = options(items,r => [r.name,r.sku].filter(Boolean).join(' · '));
      const vendor = node('div'), window = options([7,14,30],n => n+' days'), safety = number(0,1,3,90);
      window.value = '0';
      let selectedSupplier;
      function showSuppliers() {
        const suppliers = items[product.value]?.vendors ?? [];
        selectedSupplier = options(suppliers,r => r.name);
        vendor.replaceChildren(field('Saved supplier',selectedSupplier));
      }
      product.onchange = showSuppliers;
      showSuppliers();
      body.append(form('Review forecast',[field('Destination branch',location),field('Stock item',product),vendor,
        field('Demand lookback',window),field('Safety days',safety)],async () => {
        const supplier = items[product.value].vendors[selectedSupplier.value];
        const selection = {...source,location:data.locations[location.value].id,product:items[product.value].id,
          supplier:supplier.id,window:[7,14,30][window.value],safety:Number(safety.value)};
        const report = await call('review',selection);
        await preview(report,selection,data.suppliers);
      }));
    }

    function showEvidence(review) {
      const history = node('details'), paid = node('ul'), orders = node('ul');
      history.append(node('summary','Sales receipts and outstanding orders'));
      for (const sale of review.sales) paid.append(node('li',sale.day+' · '+sale.out+' · '+sale.sale+' · '+sale.receiptRevision));
      for (const order of review.orders) orders.append(node('li',order.reference+' · '+order.remaining+' due '+
        (order.due ?? 'on an unknown date')+' · '+order.confirmation));
      history.append(node('h4','Till receipts'),paid,node('h4','Open purchase orders'),orders);
      return history;
    }

    async function preview(review, source, suppliers) {
      body.replaceChildren(back(),button('Change forecast inputs',() => chooser({
        business:source.business,project:source.project,revision:source.revision})),
        node('h3',review.name+' · '+review.destination),forecastFacts(review),showEvidence(review));
      if (!suppliers.length) {
        body.append(node('p','Invite and confirm a supplier account in Account Management before sending.'));
        return;
      }
      const supplier = options(suppliers,r => r.name);
      const quantity = number(review.pack,review.pack,review.suggested === '0' ? '' : review.suggested);
      const price = number(0,'.01',review.unitPrice ?? '');
      const note = node('textarea');
      note.required = true;
      note.maxLength = 600;
      body.append(node('p','Requested delivery · '+review.promised),
        form('Send purchase order',[field('Supplier account',supplier),field('Order quantity',quantity),
          field('Unit price in '+review.currency,price),field('Buying decision',note)],async () => {
          const order = await signed('send',{...source,supplierAccount:suppliers[supplier.value].id,
            digest:review.digest,quantity:quantity.value,unitPrice:price.value,note:note.value.trim()});
          await details(order.id);
          return 'Purchase sent to the supplier in Records.';
        }));
    }

    async function details(id) {
      const order = await call('purchase',{purchase:id});
      const t = order.terms;
      body.replaceChildren(back(),node('h3',t.reference),node('p',order.businessName),
        facts([['Destination',t.destination],['Supplier',t.supplierName],['Item',t.name],
          ['SKU',t.sku],['Quantity',t.quantity+' '+t.unit],['Unit price',amount(t.unitPrice,t.currency)],
          ['Total',amount(t.total,t.currency)],['Delivery date',t.promised]]));
      if (order.confirmedAt) body.append(node('p','Supplier confirmed · '+order.signedBy));
      else if (!order.buyer && !order.delivered) {
        body.append(node('p','Accept this purchase order into My files from Records before confirming the terms.'));
        if (host.desktop.appAvailable?.('records')) body.append(button('Open Records',() => { dialog.close(); host.desktop.launch('records'); }));
      } else if (!order.buyer) body.append(button('Confirm destination, price and date',async () => {
        await signed('confirm',{purchase:id,digest:order.digest});
        await details(id);
        return 'Supplier confirmation recorded.';
      }));
      else body.append(node('p','Awaiting supplier confirmation'));
      if (order.received !== undefined) {
        body.append(facts([['Received',order.received+' '+t.unit],['Still on order',order.remaining+' '+t.unit]]));
      }
      if (order.receipts?.length) {
        const receipts = node('ul');
        for (const receipt of order.receipts) {
          receipts.append(node('li',`${receipt.quantity} ${t.unit} · ${amount(receipt.amount,t.currency)} · ${receipt.reference}`));
        }
        body.append(node('h4','Accepted stock receipts'),receipts);
      }
      if (order.forecast) body.append(node('h4','Forecast used for this order'),node('p',order.buyerNote),
        forecastFacts(order.forecast),showEvidence(order.forecast));
    }

    void run(directory);
  }
}
