const title = 'Farm harvests';
const measure = (value, unit) => value + ' ' + unit;

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function facts(rows) {
  const list = node('dl');
  for (const [label, value] of rows) list.append(node('dt',label),node('dd',value));
  return list;
}

function field(label, input) {
  const element = node('label',label);
  element.className = 'staff-field';
  element.append(input);
  return element;
}

function choices(rows, label) {
  const select = node('select');
  select.required = true;
  select.add(new Option('Choose an option',''));
  for (const [index,row] of rows.entries()) select.add(new Option(label(row),String(index)));
  if (rows.length===1) select.selectedIndex=1;
  return select;
}

function day(value) {
  const input = node('input');
  input.type='date';
  input.value=value;
  input.required=true;
  return input;
}

function statusOf(batch) {
  if (batch.receipt) return 'Received';
  return batch.canceledAt ? 'Canceled' : 'Awaiting storekeeper';
}

function quantities(rows, season = false) {
  const list = node('ul');
  for (const row of rows) {
    const amounts = ['Measured '+measure(row.gross,row.unit),'Lost '+measure(row.loss,row.unit),
      'Saleable '+measure(row.saleable,row.unit)];
    if (season) amounts.push('Received '+measure(row.received,row.unit));
    list.append(node('li',row.name+' · '+amounts.join(' · ')));
  }
  return list;
}

export function installFarmHarvests(studio, context, signal) {
  const launch = node('button',title);
  launch.type='button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click',open,{signal});

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog=node('dialog'), header=node('header'), top=node('div'), body=node('section'), status=node('p');
    const close=node('button','Close');
    dialog.className='binary-studio-staff';
    dialog.setAttribute('aria-label',title);
    status.setAttribute('role','status');
    close.type='button';
    const stop=()=>dialog.close();
    close.onclick=stop;
    top.append(node('h2',title),close);
    header.append(top,status);
    dialog.append(header,body);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort',stop,{once:true});
    dialog.addEventListener('close',()=>{
      signal.removeEventListener('abort',stop);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    },{once:true});

    async function run(action) {
      if (body.inert || !dialog.open || signal.aborted || !context.valid()) return;
      status.textContent='';
      body.inert=true;
      try { await action(); }
      catch (error) { if (dialog.open) status.textContent=error.message; }
      finally { body.inert=false; }
    }

    async function request(operation, fields={}) {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Farm harvests closed.','AbortError');
      return context.files.request(operation,{resource:'inventory',...fields});
    }
    const call=(operation,fields)=>request('farm-'+operation,fields);

    function button(label, action) {
      const control=node('button',label);
      control.type='button';
      control.onclick=()=>run(action);
      return control;
    }

    function form(label, fields, action) {
      const element=node('form'), submit=node('button',label);
      submit.type='submit';
      element.append(...fields,submit);
      element.onsubmit=event=>{event.preventDefault();void run(action);};
      return element;
    }

    async function directory() {
      const catalog=await call('list');
      body.replaceChildren();
      if (catalog.businesses.length) body.append(button('Choose a farm stockroom',()=>selectBook(catalog.businesses)));
      if (!catalog.batches.length) body.append(node('p','No harvest handoffs.'));
      for (const batch of catalog.batches) {
        const card=node('article');
        card.append(node('h3',batch.operation),node('p',[batch.work.target,batch.destinationName,statusOf(batch)].join(' · ')),
          button('Open handoff',async()=>details(await call('batch-details',{batch:batch.id}))));
        body.append(card);
      }
    }

    const back=()=>button('All harvest handoffs',directory);
    async function selectBook(businesses) {
      const books=[];
      let after=null;
      do {
        const page=await request('project-list',{after});
        books.push(...page.projects);
        after=page.next;
      } while (after);
      body.replaceChildren(back(),node('h3','Choose a farm stockroom'));
      if (!books.length) {
        body.append(node('p','Save a farm stockroom with accepted Estate work.'));
        return;
      }
      const business=choices(businesses,row=>row.name), book=choices(books,row=>row.title);
      const active=books.findIndex(row=>row.id===studio.inspect().project);
      if (active>=0) book.value=String(active);
      body.append(form('Open farm stockroom',[field('Business',business),field('Saved stockroom',book)],()=>{
        const row=books[book.value];
        return stockroom({business:businesses[business.value].id,project:row.id,revision:row.acceptedRevision});
      }));
    }

    async function stockroom(source) {
      const book=await call('options',source);
      body.replaceChildren(back(),node('h3','Accepted plot and herd work'));
      if (!book.work.length) body.append(node('p','Record Estate work from a completed visit for this business.'));
      for (const row of book.work) {
        const work=row.work;
        const card=node('article');
        card.append(node('h4',row.name),node('p',[work.parcel,work.target,work.day].join(' · ')),
          quantities(row.amounts),button('Reconcile season',()=>season(source,row)));
        if (row.batch) card.append(button('Open handoff',async()=>details(await call('batch-details',{batch:row.batch}))));
        else if (row.amounts.some(line=>line.saleable>0) && book.keepers.length) {
          card.append(button('Prepare store handoff',()=>prepare(source,row,book)));
        }
        body.append(card);
      }
      if (book.work.length && !book.keepers.length) body.append(node('p','Appoint a storekeeper in Account Management.'));
    }

    function prepare(source,row,book) {
      const stores=book.locations.filter(location=>location.id!==row.locationId);
      const target=crypto.randomUUID();
      body.replaceChildren(back(),button('Back to farm work',()=>stockroom(source)),node('h3',row.name),
        facts([['Source plot or herd',row.work.target],['Staging location',row.locationName],['Visit revision',row.work.visitRevision]]),
        quantities(row.amounts));
      if (!stores.length) {
        body.append(node('p','Add a store location to the farm stockroom.'));
        return;
      }
      const keeper=choices(book.keepers,person=>person.name), store=choices(stores,location=>location.name);
      body.append(form('Send to storekeeper',[field('Storekeeper',keeper),field('Receiving store',store)],async()=>{
        details(await call('offer',{...source,target,work:row.id,destination:stores[store.value].id,keeper:book.keepers[keeper.value].id}));
      }));
    }

    function details(batch) {
      body.replaceChildren(back(),node('h3',batch.operation),
        facts([['Status',statusOf(batch)],['Parcel',batch.work.parcel],['Plot or herd',batch.work.target],
          ['Harvest date',batch.work.day],['Staging location',batch.fromName],['Receiving store',batch.destinationName],
          ['Storekeeper',batch.keeper],['Completed visit revision',batch.work.visitRevision]]),quantities(batch.amounts));
      if (batch.receipt) {
        body.append(facts([['Received by',batch.receipt.signedBy],['Stockroom receipt',batch.receipt.receivedRevision]]));
      } else if (!batch.canceledAt && batch.manager) {
        body.append(button('Cancel handoff',async()=>details(await call('cancel',{batch:batch.id}))));
      } else if (!batch.canceledAt) {
        body.append(button('Receive saleable output',async()=>details(await call('receive',{batch:batch.id,digest:batch.digest}))));
      }
    }

    function season(source,row) {
      const first=day(row.work.day.slice(0,4)+'-01-01'), last=day(row.work.day.slice(0,4)+'-12-31');
      const results=node('section');
      body.replaceChildren(back(),button('Back to farm work',()=>stockroom(source)),
        node('h3','Season for '+row.work.target),form('Review season',[field('From',first),field('Through',last)],async()=>{
          report(results,await call('season',{...source,work:row.id,from:first.value,through:last.value}));
        }),results);
    }

    function report(results,summary) {
      const inputs=node('ul'), work=node('ul'), equipment=node('ul');
      for (const row of summary.inputs) inputs.append(node('li',row.name+' · '+measure(row.used,row.unit)));
      for (const row of summary.work) work.append(node('li',[row.name,row.work.day,row.work.visitRevision,row.receipt].filter(Boolean).join(' · ')));
      for (const row of summary.equipment) equipment.append(node('li',[row.name,row.work.minutes+' minutes',
        row.work.target,row.work.assetRevision,...row.lines.map(line=>line.name+' · '+measure(Math.abs(line.delta),line.unit))].join(' · ')));
      results.replaceChildren(facts([['Labor minutes',summary.laborMinutes],['Stockroom revision',summary.sourceRevision]]),
        node('h4','Inputs used'),inputs,node('h4','Harvest, losses and receipts'),quantities(summary.outputs,true),
        node('h4','Accepted work and stockroom receipts'),work);
      if (summary.equipment.length) results.append(node('h4','Equipment work on this parcel'),equipment);
    }

    void run(directory);
  }
}
