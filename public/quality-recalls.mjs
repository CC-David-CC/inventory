const title='Quality and recalls';

function node(tag,text) {
  const element=document.createElement(tag);
  if (text!==undefined) element.textContent=text;
  return element;
}

function field(label,input) {
  const tag=node('label',label);
  tag.className='staff-field';
  tag.append(input);
  return tag;
}

function options(rows,label) {
  const select=node('select');
  select.required=true;
  select.add(new Option('Choose an option',''));
  for (const [i,row] of rows.entries()) select.add(new Option(label(row),String(i)));
  if (rows.length===1) select.selectedIndex=1;
  return select;
}

function numeric(max) {
  const input=node('input');
  input.type='number';
  input.min='.001';
  input.max=max;
  input.step='.001';
  input.required=true;
  return input;
}

function textInput(limit,multiline=false) {
  const field=node(multiline?'textarea':'input');
  field.maxLength=limit;
  field.required=true;
  return field;
}

function facts(rows) {
  const list=node('dl');
  for (const [label,value] of rows) list.append(node('dt',label),node('dd',value));
  return list;
}

export function installQualityRecalls(studio,host,context,signal) {
  const launch=node('button',title);
  launch.type='button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click',open,{signal});

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog=node('dialog'), header=node('header'), top=node('div'), content=node('section'), status=node('p');
    dialog.className='binary-studio-staff';
    dialog.setAttribute('aria-label',title);
    status.setAttribute('role','status');
    const close=node('button','Close');
    const stop=()=>dialog.close();
    close.type='button';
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
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Recall view closed.','AbortError');
      return context.files.request('recall-'+operation,{resource:'inventory',...fields});
    }

    function button(label,action) {
      const element=node('button',label);
      element.type='button';
      element.onclick=()=>run(action);
      return element;
    }

    function form(label,fields,action) {
      const element=node('form'), submit=node('button',label);
      submit.type='submit';
      element.append(...fields,submit);
      element.onsubmit=event=>{event.preventDefault();void run(action);};
      return element;
    }

    const back=()=>button('All quality work',directory);
    const showLot=async id=>lotView(await call('details',{batch:id}));

    function appButton(name,id) {
      return button(name,()=>{
        dialog.close();
        host.desktop.launch(id);
      });
    }

    async function directory() {
      const data=await call('list');
      content.replaceChildren();
      if (!data.production.length && !data.lots.length && !data.notices.length) content.append(node('p','No quality work.'));
      for (const lot of data.lots) {
        const card=node('article');
        card.append(node('h3',lot.product),node('p',lot.bin+' · '+lot.id),button('Open lot',()=>showLot(lot.id)));
        content.append(card);
      }
      for (const batch of data.production) {
        const card=node('article');
        card.append(node('h3',batch.title));
        if (batch.workers.length) card.append(button('Enroll finished lot',()=>enroll(batch)));
        content.append(card);
      }
      for (const row of data.notices) {
        const card=node('article');
        card.append(node('h3',row.reference),node('p',row.product+' · '+row.quantity+' '+row.unit),
          button('Open my notice',()=>notice(row)));
        content.append(card);
      }
    }

    function enroll(batch) {
      const workers=options(batch.workers,w=>w.name);
      content.replaceChildren(back(),node('h3',batch.title),
        node('p','Enroll the main output in its separate finished-goods bin before shipment.'),
        form('Start lot tracking',[field('Distributor',workers)],async()=>lotView(
          await call('enroll',{batch:batch.id,distributor:batch.workers[workers.value].id}))));
    }

    function lotView(lot) {
      const inputs=node('ul');
      for (const row of lot.source.inputs) inputs.append(node('li',row.name+' · '+row.quantity+' '+row.unit));
      content.replaceChildren(back(),node('h3',lot.product),facts([['Batch reference',lot.id],['Bin',lot.bin],
        ['Original output',lot.quantity+' '+lot.unit],['Available from this lot',lot.available+' '+lot.unit],
        ['Input issue revision',lot.source.materialRevision],['Output receipt revision',lot.source.outputRevision]]),
        node('h4','Inputs issued for this batch'),inputs);
      if (lot.failure) {
        content.append(facts([['Inspection failure',lot.failure.reason],['Quarantined on site',lot.failure.quarantined+' '+lot.unit],
          ['Returned to quarantine',lot.failure.returned+' '+lot.unit],['Stock revision',lot.failure.revision]]));
      } else {
        if (lot.mayReview) {
          const reason=textInput(600,true);
          content.append(form('Fail inspection and quarantine',[field('Inspection finding',reason)],async()=>lotView(
            await call('fail',{batch:lot.id,reason:reason.value.trim()}))));
        }
        if (lot.mayDistribute && lot.available>0 && lot.customers.length) {
          const customer=options(lot.customers,p=>p.name), destination=textInput(160), quantity=numeric(lot.available);
          const target=crypto.randomUUID();
          content.append(form('Dispatch lot stock',[field('Customer',customer),field('Shipment destination',destination),
            field('Shipment quantity',quantity)],async()=>lotView(await call('dispatch',{batch:lot.id,target,
              customer:lot.customers[customer.value].id,destination:destination.value.trim(),quantity:Number(quantity.value)}))));
        }
      }
      for (const row of lot.recipients) content.append(recipient(lot,row));
    }

    function recipient(lot,row) {
      const card=node('article');
      card.append(node('h4',row.customer),facts([['Quantity dispatched',row.quantity+' '+lot.unit],
        ['Shipment reference',row.reference],['Shipment destination',row.destination],
        ['Fleet delivery',row.fleet?.revision??'Awaiting delivery evidence']]));
      if (lot.mayDistribute && !row.fleet) card.append(button('Link shipment delivery',
        ()=>fleet(lot,row.id,'shipment',row.reference,row.destination)));
      if (lot.failure && lot.mayReview && !row.notice) {
        const target=crypto.randomUUID();
        card.append(button('Send recall notice in Records',async()=>lotView(await call('notice-send',{shipment:row.id,target}))));
      }
      if (row.notice) card.append(node('p',row.noticeAccepted?'Customer accepted the Records notice':'Recall notice sent in Records'));
      for (const entry of row.cases) {
        const returned=node('section');
        returned.append(node('h5','Return · '+entry.quantity+' '+lot.unit),
          facts([['Help Desk ticket revision',entry.ticketRevision],['Return reference',entry.returnReference],
            ['Return destination','Recall quarantine'],['Fleet return',entry.returnFleet?.revision??'Awaiting return evidence']]));
        if (lot.mayDistribute && !entry.returnFleet) returned.append(button('Link delivered return',
          ()=>fleet(lot,entry.id,'return',entry.returnReference,'Recall quarantine')));
        if (entry.replacementRevision) {
          returned.append(facts([['Replacement stock revision',entry.replacementRevision],['Replacement reference',entry.replacementReference],
            ['Fleet replacement',entry.replacementFleet?.revision??'Awaiting replacement delivery']]));
          if (lot.mayDistribute && !entry.replacementFleet) returned.append(button('Link replacement delivery',
            ()=>fleet(lot,entry.id,'replacement',entry.replacementReference,row.destination)));
        } else if (lot.mayDistribute && entry.returnFleet) returned.append(button('Choose replacement stock',()=>replacement(lot,entry)));
        card.append(returned);
      }
      return card;
    }

    async function fleet(lot,target,phase,reference,destination) {
      const books=await call('fleet-books',{batch:lot.id});
      content.replaceChildren(back(),button('Back to lot',()=>showLot(lot.id)),node('h3','Link Fleet delivery'),
        facts([['Fleet order reference',reference],['Fleet destination',destination]]));
      if (host.desktop.appAvailable?.('fleet')) content.append(appButton('Open Fleet','fleet'));
      if (!books.length) {
        content.append(node('p','Save the delivered stop in Fleet first.'));
        return;
      }
      const selected=options(books,b=>b.title);
      content.append(form('Attach signed Fleet delivery',[field('Saved Fleet project',selected)],async()=>{
        const book=books[selected.value];
        lotView(await call('fleet-attach',{target,phase,project:book.id,revision:book.revision}));
      }));
    }

    async function replacement(lot,entry) {
      const bins=(await call('replacement-bins',{batch:lot.id})).filter(b=>b.available>=entry.quantity);
      content.replaceChildren(back(),button('Back to lot',()=>showLot(lot.id)),node('h3','Issue replacement stock'));
      if (!bins.length) {
        content.append(node('p','There is no separate bin with enough available stock.'));
        return;
      }
      const selected=options(bins,b=>b.label+' · '+b.available+' '+lot.unit);
      content.append(form('Issue replacement',[field('Replacement source bin',selected)],async()=>{
        lotView(await call('replace',{case:entry.id,source:bins[selected.value].id}));
      }));
    }

    function notice(row) {
      content.replaceChildren(back(),node('h3',row.reference),facts([['Affected item',row.product],
        ['Quantity in your shipment',row.quantity+' '+row.unit],['Inspection finding',row.reason],
        ['Help Desk ticket subject',row.ticketTitle]]));
      if (!row.noticeAccepted) {
        content.append(node('p','Accept the addressed recall notice in Records.'));
        if (host.desktop.appAvailable?.('records')) content.append(appButton('Open Records','records'));
        return;
      }
      if (host.desktop.appAvailable?.('help-desk')) content.append(appButton('Open Help Desk','help-desk'));
      for (const entry of row.cases) {
        content.append(facts([['Return quantity',entry.quantity+' '+row.unit],['Return reference',entry.returnReference],
          ['Return status',entry.returnFleet?'Returned to quarantine':'Awaiting return'],
          ['Replacement status',entry.replacementFleet?'Delivered':entry.replacementRevision?'Dispatched':'Awaiting replacement']]));
      }
      const remaining=row.quantity-row.cases.reduce((total,c)=>total+c.quantity,0);
      if (remaining>0) content.append(button('Link my Help Desk ticket',()=>ticket(row,remaining)));
    }

    async function ticket(row,maximum) {
      const books=await call('helpdesk-books',{shipment:row.id});
      content.replaceChildren(back(),node('h3','Request the return'),facts([['Help Desk ticket subject',row.ticketTitle]]));
      if (!books.length) {
        content.append(node('p','Save a Help Desk project with the exact ticket subject first.'));
        if (host.desktop.appAvailable?.('help-desk')) content.append(appButton('Open Help Desk','help-desk'));
        return;
      }
      const selected=options(books,b=>b.title), quantity=numeric(maximum), target=crypto.randomUUID();
      content.append(form('Submit return request',[field('Saved Help Desk project',selected),field('Return quantity',quantity)],async()=>{
        const book=books[selected.value];
        const result=await call('request',{shipment:row.id,target,helpBook:book.id,revision:book.revision,quantity:Number(quantity.value)});
        notice({...row,...result});
      }));
    }

    void run(directory);
  }
}
