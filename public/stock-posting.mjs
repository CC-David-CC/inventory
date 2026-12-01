function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function label(text, input) {
  const node = element('label', text + ' ');
  node.append(input);
  return node;
}

function button(text, action) {
  const control = element('button', text);
  control.type = 'button';
  control.onclick = action;
  return control;
}

export function installStockPosting(view, context, signal) {
  const request = (operation, fields={}) => context.files.request(operation, {resource:'inventory', ...fields});
  const launch = button('Stock posting', open);
  view.element.querySelector('.binary-studio-tools').append(launch);

  function open() {
    if (view.element.querySelector('.inventory-stock-posting')) return;
    const dialog = element('dialog');
    dialog.className = 'inventory-stock-posting';
    dialog.setAttribute('aria-label','Stock posting');
    dialog.style.cssText = 'max-width:90vw;max-height:85dvh;overflow:auto';
    const business = element('select'), till = element('select'), location = element('select');
    const status = element('p'), receipts = element('ul');
    status.setAttribute('role','status');
    const source = view.inspect();
    const target = source.project ? {project:source.project} : {path:source.path};
    const saved = Boolean((source.project || source.path) && source.acceptedRevision && !source.dirty);
    let busy = false;
    const refresh = button('Refresh stock receipts', () => run(readStatus));
    const connect = button('Connect till location', () => run(async () => {
      const selected = view.inspect();
      if (selected.dirty || selected.path !== source.path || selected.project !== source.project ||
          selected.acceptedRevision !== source.acceptedRevision) {
        throw Error('Save or reopen the stockroom before connecting a till.');
      }
      try {
        await request('stock-connect',{business:business.value,...target,revision:source.acceptedRevision,
          route:till.value,location:location.value});
      } catch (error) {
        if (error.status === 409) throw Error('Reopen the latest stockroom before connecting another till.');
        throw error;
      }
      await loadOptions();
    }));
    const close = button('Close', () => dialog.close());
    dialog.append(element('h2','Stock posting'), label('Business',business), ' ', label('Till',till), ' ',
      label('Stock location',location),status,receipts,connect,' ',refresh,' ',close);

    function update() {
      business.disabled = busy || !saved;
      refresh.disabled = business.disabled || !business.value;
      till.disabled = location.disabled = refresh.disabled;
      connect.disabled = refresh.disabled || !till.value || !location.value;
    }
    async function run(action) {
      if (busy || !dialog.open || signal.aborted) return;
      busy = true;
      update();
      try { await action(); }
      catch (error) { if (dialog.open && !signal.aborted) status.textContent = error.message; }
      finally { busy = false; update(); }
    }
    async function readStatus() {
      const {status: rows} = await request('stock-status',{business:business.value,...target});
      const posted = rows.filter(row => row.revision).length;
      status.textContent = `${posted} stock movements posted · ${rows.length-posted} pending`;
      receipts.replaceChildren(...rows.map(row => element('li',
        [row.day,row.source,row.revision ?? row.issue ?? 'Pending'].join(' · '))));
    }
    async function loadOptions() {
      const {options} = await request('stock-options',{business:business.value,...target});
      till.replaceChildren(new Option('Choose a till',''),...options.tills.map(row => {
        const option = new Option(row.name + (row.connected ? ' · Connected' : ''),row.route);
        option.disabled = row.connected;
        return option;
      }));
      location.replaceChildren(new Option('Choose a location',''),
        ...options.locations.map(row => new Option(row.name,row.id)));
      await readStatus();
    }
    business.onchange = () => run(loadOptions);
    till.onchange = location.onchange = update;
    const stop = () => dialog.close();
    dialog.onclose = () => {
      signal.removeEventListener('abort',stop);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    };
    signal.addEventListener('abort',stop,{once:true});
    view.element.append(dialog);
    dialog.showModal();
    void run(async () => {
      if (!saved) throw Error('Save the stockroom first.');
      const {businesses} = await request('team-list');
      business.append(...businesses.filter(row => row.role === 'manager').map(row => new Option(row.name,row.id)));
      if (!business.value) throw Error('A business manager can connect a stockroom.');
      await loadOptions();
    });
  }
}
