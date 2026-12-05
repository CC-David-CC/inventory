const title = 'Wholesale orders';

function node(tag,text) {
  const element=document.createElement(tag);
  if (text!==undefined) element.textContent=text;
  return element;
}

function field(name,input) {
  const label=node('label',name);
  label.className='staff-field';
  label.append(input);
  return label;
}

function choice(rows,caption) {
  const select=node('select');
  select.required=true;
  select.add(new Option('Choose an option',''));
  for (const [i,row] of rows.entries()) select.add(new Option(caption(row),String(i)));
  if (rows.length===1) select.selectedIndex=1;
  return select;
}

function number(step,min) {
  const input=node('input');
  input.type='number';
  input.step=step;
  input.min=min;
  return input;
}

function facts(rows) {
  const list=node('dl');
  for (const [key,value] of rows) list.append(node('dt',key),node('dd',value));
  return list;
}

function amount(value,currency) {
  return new Intl.NumberFormat(undefined,{style:'currency',currency}).format(value);
}

export function installWholesaleOrders(studio,host,context,signal) {
  const launch=node('button',title);
  launch.type='button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click',open,{signal});

  function open() {
    if (!context.valid() || signal.aborted || studio.element.querySelector('dialog[open]')) return;
    const dialog=node('dialog'), header=node('header'), top=node('div'), status=node('p'), content=node('section');
    dialog.className='binary-studio-staff';
    dialog.setAttribute('aria-label',title);
    status.setAttribute('role','status');
    const close=node('button','Close');
    close.type='button';
    const stop=()=>dialog.close();
    close.onclick=stop;
    top.append(node('h2',title),close);
    header.append(top,status);
    dialog.append(header,content);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort',stop,{once:true});
    dialog.addEventListener('close',()=>{
      signal.removeEventListener('abort',stop);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    },{once:true});

    async function run(action) {
      if (content.inert || !dialog.open || signal.aborted || !context.valid()) return;
      status.textContent='';
      content.inert=true;
      try { await action(); }
      catch (error) { if (dialog.open) status.textContent=error.message; }
      finally { content.inert=false; }
    }

    function call(operation,fields={}) {
      return context.files.request('wholesale-'+operation,{resource:'inventory',...fields});
    }

    function button(text,action) {
      const control=node('button',text);
      control.type='button';
      control.onclick=()=>run(action);
      return control;
    }

    function form(text,fields,action) {
      const element=node('form'),submit=node('button',text);
      submit.type='submit';
      element.append(...fields,submit);
      element.onsubmit=event=>{event.preventDefault();void run(action);};
      return element;
    }

    async function projects(resource) {
      const rows=[];
      let after=null;
      do {
        const result=await context.files.request('project-list',{resource,after});
        rows.push(...result.projects);
        after=result.next;
      } while (after && dialog.open && context.valid() && !signal.aborted);
      return rows;
    }

    const back=()=>button('All wholesale orders',directory);
    const show=async id=>detail(await call('details',{order:id}));

    function jump(text,app) {
      return button(text,()=>{
        dialog.close();
        host.desktop.launch(app);
      });
    }

    async function directory() {
      const {orders,businesses}=await call('list');
      content.replaceChildren();
      if (businesses.length) content.append(button('New wholesale order',()=>begin(businesses)));
      for (const row of orders) {
        const card=node('article');
        card.append(node('h3',row.title),node('p',row.client),button('Open order',()=>show(row.id)));
        content.append(card);
      }
      if (!orders.length) content.append(node('p','No wholesale orders are assigned to this account.'));
    }

    async function begin(businesses) {
      const [pipeline,stock]=await Promise.all([projects('crm'),projects('inventory')]);
      const business=choice(businesses,row=>row.name), crm=choice(pipeline,row=>row.title), store=choice(stock,row=>row.title);
      content.replaceChildren(back(),node('h3','New wholesale order'),
        form('Review the saved work',[field('Selling business',business),field('Saved CRM pipeline',crm),
          field('Saved stockroom',store)],async ()=>{
          const selected={business:businesses[business.value].id,crm:pipeline[crm.value].id,
            crmRevision:pipeline[crm.value].acceptedRevision,stockroom:stock[store.value].id,
            stockRevision:stock[store.value].acceptedRevision};
          offer(selected,await call('options',selected));
        }));
      if (!pipeline.length) content.append(jump('Open CRM','crm'));
      if (!stock.length) content.append(node('p','Save the stockroom before offering an order.'));
    }

    function offer(selected,data) {
      const deal=choice(data.deals,row=>row.title+' · '+row.client);
      const buyer=choice(data.buyers,row=>row.name), warehouse=choice(data.warehouse,row=>row.name);
      const billing=choice(data.billing,row=>row.name), dest=node('input'), items=node('section');
      dest.required=true;
      dest.maxLength=160;
      const lines=[];
      const target=crypto.randomUUID();

      function addLine() {
        const product=choice(data.products,row=>row.name+' · '+row.sku+' · '+row.unit);
        const bin=choice(data.bins,row=>row.name), qty=number('.001','.001'), rate=number('.01','.01');
        const row=node('fieldset'), legend=node('legend');
        const line={row,product,bin,qty,rate};
        qty.required=rate.required=true;
        const fromProduct=()=>{
          const item=product.value===''?null:data.products[product.value];
          rate.value=item?.rate??'';
          qty.step=item?.unit==='each'?'1':'.001';
          qty.min=qty.step;
        };
        product.onchange=fromProduct;
        fromProduct();
        const remove=node('button','Remove line');
        remove.type='button';
        remove.onclick=()=>{
          if (lines.length<2) return;
          lines.splice(lines.indexOf(line),1);
          row.remove();
          updateLabels();
        };
        row.append(legend,field('Stock item',product),field('Source location',bin),field('Ordered quantity',qty),
          field('Unit price in '+data.currency,rate),remove);
        line.legend=legend;
        line.remove=remove;
        lines.push(line);
        items.append(row);
        updateLabels();
      }

      const add=node('button','Add line');
      add.type='button';
      add.onclick=addLine;
      function updateLabels() {
        for (const [i,line] of lines.entries()) {
          line.legend.textContent='Order line '+(i+1);
          line.remove.hidden=lines.length===1;
        }
        add.disabled=lines.length>=100;
      }
      addLine();

      content.replaceChildren(back(),node('h3','Send terms to the buyer'),
        form('Offer order',[field('Won opportunity',deal),field('Buyer account',buyer),field('Warehouse operator',warehouse),
          field('Billing clerk',billing),field('Delivery destination',dest),items,add],async ()=>{
          const picked=data.deals[deal.value];
          const body={target,...selected,pipeline:picked.pipeline,deal:picked.id,buyer:data.buyers[buyer.value].id,
            warehouse:data.warehouse[warehouse.value].id,billing:data.billing[billing.value].id,destination:dest.value.trim(),
            lines:lines.map(l=>({product:data.products[l.product.value].id,bin:data.bins[l.bin.value].id,
              quantity:l.qty.valueAsNumber,rate:l.rate.valueAsNumber}))};
          detail(await call('offer',body));
        }));
    }

    function detail(order) {
      const is=role=>order.roles.includes(role);
      const money=value=>amount(value,order.currency);
      const ref=order.released?'Remaining stock released':order.accepted?'Accepted by buyer':'Awaiting buyer acceptance';
      content.replaceChildren(back(),node('h3',order.title),facts([
        ['Client',order.client],['Destination',order.destination],['Order status',ref],
        ['Outstanding receivable',money(order.due)],['CRM revision',order.crmRevision],
      ]));
      for (const line of order.lines) {
        const article=node('article');
        article.append(node('h4',line.name+' · '+line.sku),facts([
          ['Ordered quantity',line.quantity+' '+line.unit],['Unit price',money(line.rate)+' per '+line.unit],['Source location',line.bin],
          ['Reserved',line.reserved+' '+line.unit],['In transit',line.inTransit+' '+line.unit],
          ['Unfilled quantity',line.unfilled+' '+line.unit],
        ]));
        content.append(article);
      }
      if (is('buyer') && !order.accepted && !order.released) {
        content.append(button('Accept order and reserve stock',async ()=>detail(await call('accept',{order:order.id}))));
      }
      const dispatchable=order.lines.filter(line=>line.reserved>0);
      if (is('warehouse') && dispatchable.length>0) {
        const target=crypto.randomUUID();
        const counts=dispatchable.map(line=>{
          const qty=number(line.unit==='each'?'1':'.001','0');
          qty.max=line.reserved;
          return {line,qty};
        });
        const action=form('Record shipment',counts.map(({line,qty})=>
            field('Ship '+line.name+' from '+line.bin+' ('+line.unit+')',qty)),async ()=>{
          const lines=counts.filter(({qty})=>qty.valueAsNumber>0).map(({line,qty})=>
            ({position:line.position,quantity:qty.valueAsNumber}));
          detail(await call('dispatch',{order:order.id,target,lines}));
        });
        content.append(action);
      }
      if (is('seller') && !order.released && !order.shipments.some(s=>!s.received)) {
        const release=node('details');
        release.append(node('summary','Release the rest of this order'),node('p','The unshipped reservation returns to available stock.'),
          button('Confirm release',async ()=>detail(await call('release',{order:order.id}))));
        content.append(release);
      }

      for (const shipment of order.shipments) {
        const article=node('article');
        article.append(node('h4','Shipment'),node('p',shipment.reference),facts([
          ['Stock movement revision',shipment.stockRevision],['Fleet evidence',shipment.fleetRevision??'Awaiting Fleet delivery'],
          ['Buyer receipt',shipment.received?'Accepted':'Awaiting receipt'],
        ]));
        for (const line of shipment.lines) {
          const terms=order.lines.find(item=>item.position===line.position);
          article.append(node('p',terms.name+' · '+line.quantity+' '+terms.unit));
        }
        if (is('warehouse') && !shipment.fleetRevision) {
          article.append(jump('Open Fleet','fleet'),button('Link Fleet evidence',()=>
            selectEvidence(order,shipment,'fleet','Signed Fleet project','Attach Fleet delivery','link-fleet')));
        }
        if (is('buyer') && shipment.fleetRevision && !shipment.received) {
          article.append(button('Confirm delivery received',async ()=>detail(await call('receive',{shipment:shipment.id}))));
        }
        if (shipment.invoice) {
          const inv=shipment.invoice;
          article.append(facts([['Invoice',inv.number],['Invoiced',money(inv.total)],['Paid',money(inv.paid)],
            ['Still due',money(inv.due)],['Invoice revision',inv.revision]]));
          for (const payment of inv.payments) {
            article.append(node('p',payment.number+' · '+payment.date+' · '+payment.method+' · '+money(payment.amount)));
          }
          if (is('billing')) article.append(jump('Open Invoicing','invoicing'));
        } else if (is('billing') && shipment.received) {
          article.append(jump('Open Invoicing','invoicing'),button('Link issued invoice',()=>
            selectEvidence(order,shipment,'invoicing','Saved invoice book','Attach issued invoice','bill-shipment')));
        }
        content.append(article);
      }
    }

    async function selectEvidence(order,shipment,app,label,submit,operation) {
      const rows=await projects(app);
      const book=choice(rows,row=>row.title);
      content.replaceChildren(button('Back to order',()=>show(order.id)),node('h3',shipment.reference),
        form(submit,[field(label,book)],async ()=>{
          const {id,acceptedRevision}=rows[book.value];
          detail(await call(operation,{shipment:shipment.id,project:id,revision:acceptedRevision}));
        }));
      if (!rows.length) content.append(node('p','Save the project first.'),jump(app==='fleet'?'Open Fleet':'Open Invoicing',app));
    }

    void run(directory);
  }
}
