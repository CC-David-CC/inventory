const title='Production batches';
const lineNames={input:'Material',output:'Main output',byproduct:'By-product',waste:'Waste'};

function node(tag,text) {
  const element=document.createElement(tag);
  if (text!==undefined) element.textContent=text;
  return element;
}

function field(label,input) {
  const element=node('label',label);
  element.className='staff-field';
  element.append(input);
  return element;
}

function choices(rows,label) {
  const select=node('select');
  select.required=true;
  select.add(new Option('Choose an option',''));
  for (const [i,row] of rows.entries()) select.add(new Option(label(row),String(i)));
  if (rows.length===1) select.selectedIndex=1;
  return select;
}

function quantity(value,min) {
  const input=node('input');
  input.type='number';
  input.step='.001';
  input.min=min;
  input.required=true;
  input.value=value;
  return input;
}

function facts(rows) {
  const list=node('dl');
  for (const [label,value] of rows) list.append(node('dt',label),node('dd',value));
  return list;
}

function costs(quote) {
  const money=value=>quote.currency+' '+(Number(value)/100).toFixed(2);
  const rows=[['Material cost',money(quote.materialCents)],['Labor cost',money(quote.laborCents)],
    ['Total batch cost',money(quote.totalCents)],['Main output value',money(quote.outputCents)],
    ['By-product value',money(quote.byproductCents)]];
  const sources=node('ul');
  for (const row of quote.labor) sources.append(node('li',row.seconds/60+' minutes · '+row.revision+' · '+row.event));
  const summary=node('section');
  summary.append(facts(rows),node('h4','Approved Time Tracking entries'),sources);
  return summary;
}

function lines(rows) {
  const list=node('ul');
  for (const row of rows) list.append(node('li',lineNames[row.kind]+' · '+row.name+' · '+row.quantity+' '+row.unit
    +(row.planned===undefined?'':' · Planned '+row.planned+' '+row.unit)));
  return list;
}

export function installProductionBatches(studio,host,context,signal) {
  const launch=node('button',title);
  launch.type='button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click',open,{signal});

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog=node('dialog'), header=node('header'), top=node('div'), body=node('section'), status=node('p');
    dialog.className='binary-studio-staff';
    dialog.setAttribute('aria-label',title);
    status.setAttribute('role','status');
    const close=node('button','Close'), stop=()=>dialog.close();
    close.type='button';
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

    async function request(operation,fields={}) {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Production batches closed.','AbortError');
      return context.files.request(operation,{resource:'inventory',...fields});
    }
    const call=(operation,fields)=>request('production-'+operation,fields);
    const back=()=>button('All production batches',directory);

    function button(label,action) {
      const control=node('button',label);
      control.type='button';
      control.onclick=()=>run(action);
      return control;
    }

    function form(label,fields,action) {
      const control=node('form'), submit=node('button',label);
      submit.type='submit';
      control.append(...fields,submit);
      control.onsubmit=event=>{event.preventDefault();void run(action);};
      return control;
    }

    async function directory() {
      const data=await call('list');
      body.replaceChildren();
      if (data.businesses.length) body.append(button('Plan a production batch',()=>chooseBook(data.businesses)));
      if (!data.batches.length) body.append(node('p','No production batches.'));
      for (const row of data.batches) {
        const card=node('article');
        card.append(node('h3',row.title),
          node('p',row.receipt?'Received':row.materialIssue?'Awaiting receipt':'Issued to production'),
          button('Open batch',async()=>details(await call('details',{batch:row.id}))));
        body.append(card);
      }
    }

    async function chooseBook(businesses) {
      const books=[];
      let after=null;
      do {
        const page=await request('project-list',{after});
        books.push(...page.projects);
        after=page.next;
      } while (after);
      body.replaceChildren(back(),node('h3','Choose the production stockroom'));
      if (!books.length) {
        body.append(node('p','Save the production stockroom first.'));
        return;
      }
      const team=choices(businesses,r=>r.name), book=choices(books,r=>r.title);
      const active=books.findIndex(row=>row.id===studio.inspect().project);
      if (active>=0) book.value=String(active);
      body.append(form('Choose stockroom',[field('Business',team),field('Saved stockroom',book)],()=>{
        const row=books[book.value];
        return plan({business:businesses[team.value].id,project:row.id,revision:row.acceptedRevision});
      }));
    }

    async function plan(source) {
      const data=await call('options',source);
      body.replaceChildren(back(),node('h3','Plan the production order'));
      if (data.workers.length<2 || !data.timeBooks.length || !data.locations.length || !data.products.length) {
        body.append(node('p','Choose a stockroom with products and locations. Appoint two workers and share the Time Tracking book with the operator.'));
        return;
      }
      const name=node('input');
      name.required=true;
      name.maxLength=120;
      const operator=choices(data.workers,r=>r.name), keeper=choices(data.workers,r=>r.name);
      const materials=choices(data.locations,r=>r.name), receiving=choices(data.locations,r=>r.name);
      const time=choices(data.timeBooks,r=>r.title), entryList=node('div'), rows=[], kinds=Object.keys(lineNames);
      const target=crypto.randomUUID();

      function add(kind) {
        const entry=node('fieldset'), selected=choices(kinds,k=>lineNames[k]);
        const product=choices(data.products,p=>p.name+' · '+p.unit), amount=quantity('','.001');
        selected.value=String(kinds.indexOf(kind));
        const row={entry,selected,product,amount};
        rows.push(row);
        entry.append(field('Line type',selected),field('Stock item',product),field('Planned quantity',amount),
          button('Remove line',()=>{entry.remove();rows.splice(rows.indexOf(row),1);}));
        entryList.append(entry);
      }
      add('input');
      add('output');
      const extra=button('Add line',()=>{if (rows.length<40) add('byproduct');});
      body.append(form('Issue production order',[field('Batch name',name),field('Operator',operator),
        field('Storekeeper',keeper),field('Materials location',materials),field('Finished-goods location',receiving),
        field('Time Tracking book',time),entryList,extra],async()=>{
        const planned=rows.map(r=>({kind:kinds[r.selected.value],product:data.products[r.product.value].id,quantity:Number(r.amount.value)}));
        details(await call('issue',{...source,target,timeBook:data.timeBooks[time.value].id,operator:data.workers[operator.value].id,
          keeper:data.workers[keeper.value].id,title:name.value.trim(),materials:data.locations[materials.value].id,
          receiving:data.locations[receiving.value].id,lines:planned}));
      }));
    }

    function details(batch) {
      body.replaceChildren(back(),node('h3',batch.title),facts([['Batch reference',batch.id],['Operator',batch.operator],
        ['Storekeeper',batch.keeper],['Materials location',batch.materialsLocation],['Finished-goods location',batch.receivingLocation]]));
      if (batch.role==='operator') {
        const task=node('input');
        task.readOnly=true;
        task.value=batch.laborTask;
        body.append(field('Task for Time Tracking',task),node('p','Use this task in '+batch.timeBook+' and submit the saved time to the planner.'));
        if (host.desktop.appAvailable?.('time-tracking')) body.append(button('Open Time Tracking',()=>{
          dialog.close();host.desktop.launch('time-tracking');
        }));
      }
      if (!batch.materialIssue) {
        body.append(node('h4','Planned production'),lines(batch.lines));
        if (batch.role==='operator') {
          const inputs=batch.lines.map(r=>quantity(r.quantity,'0'));
          body.append(form('Sign production quantities',
            inputs.map((input,i)=>field('Actual '+lineNames[batch.lines[i].kind]+' · '+batch.lines[i].name,input)),
            async()=>details(await call('complete',{batch:batch.id,amounts:inputs.map(v=>Number(v.value))}))));
        }
        return;
      }
      body.append(node('h4','Signed production quantities'),lines(batch.materialIssue.lines),
        facts([['Material issue revision',batch.materialIssue.revision]]));
      if (batch.receipt) {
        body.append(facts([['Status','Received'],['Stock receipt revision',batch.receipt.revision]]),costs(batch.receipt.cost));
        if (batch.document) body.append(node('p','Batch record sent in Records.'),facts([['Records delivery',batch.document]]));
        else if (batch.role==='planner') {
          const target=crypto.randomUUID();
          body.append(button('Send batch record in Records',async()=>details(await call('publish',{batch:batch.id,target}))));
        }
      } else if (batch.role==='keeper' || batch.role==='planner') {
        const review=node('section');
        body.append(button('Review job cost',async()=>{
          const quote=await call('quote',{batch:batch.id});
          if (quote.awaitingLabor) {
            review.replaceChildren(node('p','Approve the operator’s Time Tracking entries for this batch before receiving.'));
            return;
          }
          review.replaceChildren(costs(quote));
          if (batch.role==='keeper') review.append(button('Receive finished goods',async()=>details(
            await call('receive',{batch:batch.id,digest:quote.digest}))));
        }),review);
      }
    }

    void run(directory);
  }
}
