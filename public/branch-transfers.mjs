const title = 'Branch transfers';
const states = {
  planned: 'Ready to dispatch', dispatched: 'Dispatched · Fleet departure pending', en_route: 'In transit',
  at_destination: 'Delivered · awaiting receipt', received: 'Received', canceled: 'Canceled',
};

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function field(label, input) {
  const element = node('label', label);
  element.className = 'staff-field';
  element.append(input);
  return element;
}

function select(rows, label) {
  const control = node('select');
  control.required = true;
  control.add(new Option('Choose an option', ''));
  for (const [index, row] of rows.entries()) control.add(new Option(label(row), String(index)));
  if (rows.length === 1) control.selectedIndex = 1;
  return control;
}

function facts(rows) {
  const list = node('dl');
  for (const [label, value] of rows) list.append(node('dt', label), node('dd', value));
  return list;
}

function matchesTransfer(row, words) {
  const terms = [row.origin, row.destination, row.reference, row.owner, states[row.state], row.state];
  const text = terms.join(' ').toLowerCase();
  return words.every(word => text.includes(word));
}

export function installBranchTransfers(studio, context, signal, commands) {
  const check = () => {
    if (signal.aborted || !context.valid()) throw new DOMException('Stockroom closed.', 'AbortError');
  };
  async function listTransfers() {
    check();
    const result = await context.files.request('branch-transfer-list', {resource:'inventory'});
    check();
    return result;
  }
  if (commands && !signal.aborted) {
    const off = commands.register({
      id:'find-transfers', description:'Find up to 20 visible branch transfers by branch, reference, owner or status.',
      parameters:{query:'One or more search words, up to 120 characters'}
    }, async args => {
      if (!args || typeof args.query !== 'string' || !args.query.trim() || args.query.length > 120 ||
          Object.keys(args).some(k => k !== 'query')) throw TypeError('Provide only a transfer query.');
      const words = args.query.toLowerCase().trim().split(/\s+/);
      const list = await listTransfers();
      const matches = list.transfers.filter(row => matchesTransfer(row, words));
      return {total:matches.length, transfers:matches.slice(0,20).map(row => ({
        reference:row.reference, origin:row.origin, destination:row.destination, owner:row.owner,
        status:states[row.state] ?? row.state
      }))};
    });
    signal.addEventListener('abort', off, {once:true});
  }
  const launch = node('button', title);
  launch.type = 'button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click', open, {signal});

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog'), header = node('header'), top = node('div'), body = node('section'), status = node('p');
    dialog.className = 'binary-studio-staff inventory-transfers';
    body.addEventListener('input', () => { status.textContent = ''; });
    dialog.setAttribute('aria-label', title);
    status.setAttribute('role', 'status');
    const close = node('button', 'Close');
    close.type = 'button';
    const stop = () => dialog.close();
    close.onclick = stop;
    top.append(node('h2', title), close);
    header.append(top, status);
    dialog.append(header, body);
    studio.element.append(dialog);
    dialog.showModal();
    signal.addEventListener('abort', stop, {once:true});
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', stop);
      dialog.remove();
      if (!signal.aborted) launch.focus();
    }, {once:true});

    let query = '';
    let focusAfterRun;
    async function run(action) {
      if (!dialog.open || body.inert || signal.aborted || !context.valid()) return;
      status.textContent = '';
      body.inert = true;
      try { await action(); }
      catch (error) { if (dialog.open) status.textContent = error.message; }
      finally {
        body.inert = false;
        if (dialog.open && focusAfterRun?.isConnected) {
          focusAfterRun.focus({preventScroll:true});
          dialog.scrollTop = 0;
        }
        focusAfterRun = null;
      }
    }

    async function request(operation, fields, resource) {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Branch transfers closed.', 'AbortError');
      const result = await context.files.request(operation, {resource, ...fields});
      check();
      if (!dialog.open) throw new DOMException('Branch transfers closed.', 'AbortError');
      return result;
    }
    const call = (operation, fields = {}) => request('branch-transfer-' + operation, fields, 'inventory');

    function button(text, action) {
      const control = node('button', text);
      control.type = 'button';
      control.onclick = () => run(action);
      return control;
    }

    function form(text, fields, action) {
      const control = node('form'), submit = node('button', text);
      submit.type = 'submit';
      control.append(...fields, submit);
      control.onsubmit = event => {
        event.preventDefault();
        void run(action);
      };
      return control;
    }

    const back = () => button('All transfers', directory);

    async function directory() {
      const data = await listTransfers();
      if (!dialog.open) return;
      body.replaceChildren();
      if (data.businesses.length) body.append(button('Plan a branch transfer', () => chooseBusiness(data.businesses)));
      if (!data.transfers.length) {
        body.append(node('p', data.businesses.length
          ? 'No transfers yet. Save a stockroom with stock at two branches, then choose Plan a branch transfer.'
          : 'No transfers are visible to you. Ask the business owner to assign you to a transfer.'));
        return;
      }
      const search = node('input'), count = node('p');
      search.type = 'search';
      search.maxLength = 120;
      search.value = query;
      search.placeholder = 'Branch, owner, reference or status';
      count.setAttribute('role', 'status');
      body.append(field('Find a transfer', search), count);
      const cards = data.transfers.map(row => {
        const card = node('article');
        const state = states[row.state] ?? row.state;
        card.append(node('h3', row.origin + ' → ' + row.destination),
          node('p', row.reference + ' · ' + row.owner + ' · ' + state),
          button('Open transfer', async () => show(await call('details', {transfer:row.id}))));
        body.append(card);
        return {card, row};
      });
      function filter() {
        query = search.value;
        const words = query.toLowerCase().trim().split(/\s+/);
        let matches = 0;
        for (const {card, row} of cards) {
          card.hidden = !matchesTransfer(row, words);
          if (!card.hidden) matches++;
        }
        count.textContent = matches ? matches + ' of ' + cards.length + ' shown' : 'No matches. Clear the search to see all transfers.';
      }
      search.addEventListener('input', filter);
      filter();
    }

    function chooseBusiness(businesses) {
      const saved = studio.inspect();
      if (!saved.project || !saved.acceptedRevision || saved.dirty) {
        throw Error('Open and save the stockroom with both branches before planning a transfer.');
      }
      const business = select(businesses, row => row.name);
      body.replaceChildren(back(), node('h3', saved.title),
        form('Choose business', [field('Business', business)], async () => {
          const source = {business:businesses[business.value].id, project:saved.project, revision:saved.acceptedRevision};
          plan(source, await call('options', source));
        }));
    }

    function plan(source, {locations, workers, products}) {
      body.replaceChildren(back(), node('h3', 'Plan the dispatch'));
      const carriers = workers.filter(row => row.fleet);
      if (locations.length < 2 || workers.length < 2 || !carriers.length || !products.length) {
        body.append(node('p', 'Save two branch locations with stock, appoint storekeepers, and give the carrier access to Fleet.'));
        return;
      }
      const origin = select(locations, row => row.name), destination = select(locations, row => row.name);
      const sender = select(workers, row => row.name), carrier = select(carriers, row => row.name);
      const receiver = select(workers, row => row.name), list = node('div');
      const transfer = crypto.randomUUID();
      const availability = node('p');
      availability.setAttribute('role', 'status');
      const controls = [];
      let itemNumber = 0;
      const available = () => products.filter(row => Number(row.stock[locations[origin.value]?.id]) > 0);
      const add = button('Add item', () => addItem());
      add.disabled = true;

      function addItem() {
        const choices = available();
        const index = ++itemNumber;
        const item = select(choices, row => row.name + ' · ' + row.sku);
        const quantity = node('input');
        quantity.type = 'number';
        quantity.required = true;
        const row = node('div'), stock = node('small');
        row.className = 'inventory-line';
        stock.id = 'available-' + transfer + '-' + index;
        stock.setAttribute('role', 'status');
        quantity.setAttribute('aria-describedby', stock.id);
        const control = {item, quantity, choices};
        const remove = button('Remove item ' + index, () => {
          controls.splice(controls.indexOf(control), 1);
          row.remove();
          add.disabled = false;
          if (!controls.length) addItem();
        });
        item.onchange = () => {
          const product = choices[item.value];
          quantity.min = quantity.step = product?.unit === 'each' ? '1' : '.001';
          quantity.max = product?.stock[locations[origin.value].id] ?? '';
          quantity.value = '';
          stock.textContent = product ? quantity.max + ' ' + product.unit + ' available' : '';
          quantity.placeholder = stock.textContent;
        };
        item.onchange();
        row.append(field('Stock item ' + index, item), field('Quantity ' + index, quantity), stock, remove);
        list.append(row);
        controls.push(control);
        add.disabled = controls.length >= Math.min(100, choices.length);
      }

      origin.onchange = () => {
        controls.length = 0;
        itemNumber = 0;
        list.replaceChildren();
        add.disabled = !available().length;
        availability.textContent = origin.value && add.disabled ? 'No stock at this branch. Choose a different sending branch.' : '';
        if (!add.disabled) addItem();
      };
      const planning = form('Review transfer plan', [field('Sending branch', origin), field('Receiving branch', destination),
        field('Sending storekeeper', sender), field('Fleet operator', carrier), field('Receiving storekeeper', receiver),
        availability, list, add], () => {
        const from = locations[origin.value], to = locations[destination.value];
        if (from.name === to.name || from.id === to.id) throw Error('Choose different sending and receiving branches.');
        if (sender.value === receiver.value) throw Error('Choose a separate receiving storekeeper.');
        if (!controls.length) throw Error('Choose stock available at the sending branch.');
        const lines = controls.map(({item, quantity, choices}) =>
          ({product:choices[item.value].id, quantity:Number(quantity.value)}));
        if (new Set(lines.map(row => row.product)).size !== lines.length) throw Error('Choose each stock item once.');
        const sending = workers[sender.value], driving = carriers[carrier.value], receiving = workers[receiver.value];
        const fields = {...source, transfer, origin:from.id, destination:to.id,
          sender:sending.id, carrier:driving.id, receiver:receiving.id, lines};
        const items = controls.map(({item, choices, quantity}) => ({...choices[item.value], quantity:quantity.value}));
        review('Transfer plan', 'Save transfer plan', 'Saving the plan does not move stock.',
          [['Route', from.name + ' → ' + to.name], ['Sending storekeeper', sending.name],
            ['Fleet operator', driving.name], ['Receiving storekeeper', receiving.name]], items,
          async () => show(await call('plan', fields)), 'Edit transfer plan');
      });
      body.append(planning);
    }

    function review(heading, label, explanation, details, lines, commit, backLabel = 'Back to transfer') {
      const previous = [...body.children];
      const list = node('ul');
      for (const line of lines) list.append(node('li', line.name + ' · ' + line.sku + ' · ' + line.quantity + ' ' + line.unit));
      const goBack = button(backLabel, () => {
        body.replaceChildren(...previous);
        focusAfterRun = body.querySelector('select, input') ?? body.querySelector('button');
      });
      const actions = node('div');
      actions.className = 'staff-preview';
      actions.append(goBack, button(label, commit));
      body.replaceChildren(node('h3', heading), node('p', explanation), facts(details), list, actions);
      focusAfterRun = goBack;
    }

    function show(data) {
      const transfer = data.id, phases = [['planned', 'Planned stockroom edition'], ['dispatch', 'Dispatch stockroom edition'],
        ['departure', 'Fleet departure edition'], ['delivery', 'Fleet delivery edition'], ['receipt', 'Receiving stockroom edition']];
      const route = data.origin + ' → ' + data.destination;
      const timeline = [['dispatchedAt', 'Dispatched'], ['departureTime', 'Fleet departure'],
        ['deliveryTime', 'Fleet delivery'], ['receivedAt', 'Received']];
      body.replaceChildren(back(), node('h3', route), node('p', states[data.state]),
        facts([['Transfer reference', data.reference], ['Business owner', data.owner]]));
      const history = node('details');
      history.append(node('summary', 'Assignments and signed revisions'),
        facts([['Sending storekeeper', data.workers.sender], ['Fleet operator', data.workers.carrier],
          ['Receiving storekeeper', data.workers.receiver],
          ...timeline.filter(([key]) => data[key]).map(([key, label]) => [label,
            new Date(data[key]).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'medium'})]),
          ...phases.filter(([key]) => data.revisions[key]).map(([key, label]) => [label, data.revisions[key]])]));
      const list = node('ul');
      for (const line of data.lines) {
        const item = node('li', line.name + ' · ' + line.sku + ' · ' + line.quantity + ' ' + line.unit);
        if (line.inTransit) item.append(node('div', line.inTransit + ' ' + line.unit + ' awaiting branch receipt'));
        if (line.lots?.length) item.append(node('div', line.lots.map(lot =>
          lot.qty + ' ' + line.unit + ' · ' + (lot.date || 'No expiry date')).join(', ')));
        list.append(item);
      }
      body.append(list);
      const pending = {
        planned: ['sender', 'sign dispatch'], dispatched: ['carrier', 'link Fleet departure'],
        en_route: ['carrier', 'link Fleet delivery'], at_destination: ['receiver', 'sign the branch receipt'],
      }[data.state];
      if (pending && !data.roles.includes(pending[0])) {
        body.append(node('p', 'Waiting for ' + data.workers[pending[0]] + ' to ' + pending[1] + '.'));
      }
      focusAfterRun = body.querySelector('button');
      const action = (label, operation, confirmation, explanation) => {
        body.append(button(label, () => review(label, confirmation, explanation,
          [['Transfer', data.reference], ['Business', data.owner], ['Route', route]], data.lines,
          async () => show(await call(operation, {transfer})))));
      };
      if (data.state === 'planned' && data.roles.includes('sender')) {
        action('Sign dispatch', 'dispatch', 'Confirm dispatch', 'Move these items out of ' + data.origin + ' and mark them in transit.');
      }
      if (data.state === 'planned' && data.roles.includes('manager')) {
        action('Cancel transfer plan', 'cancel', 'Confirm cancellation', 'Cancel this plan before dispatch. Stock will stay at ' + data.origin + '.');
      }
      if (data.roles.includes('carrier') && ['dispatched', 'en_route'].includes(data.state)) {
        const phase = data.state === 'dispatched' ? 'departed' : 'delivered';
        body.append(button(phase === 'departed' ? 'Link Fleet departure' : 'Link Fleet delivery', () => link(data, phase)));
      }
      if (data.state === 'at_destination' && data.roles.includes('receiver')) {
        action('Sign branch receipt', 'receive', 'Confirm receipt', 'Confirm these items arrived and add them to stock at ' + data.destination + '.');
      }
      body.append(history);
    }

    async function link(data, phase) {
      const projects = [];
      let after = null;
      do {
        const page = await request('project-list', {after}, 'fleet');
        projects.push(...page.projects.filter(row => !data.fleetProject || row.id === data.fleetProject));
        after = page.next;
      } while (after);
      body.replaceChildren(button('Back to transfer', () => show(data)), node('h3', 'Link signed Fleet evidence'),
        facts([['Order reference', data.reference], ['Destination', data.destination]]));
      if (!projects.length) {
        body.append(node('p', 'Save the matching delivery stop and event in Fleet first.'));
        return;
      }
      const project = select(projects, row => row.title);
      body.append(form(phase === 'departed' ? 'Attach Fleet departure' : 'Attach Fleet delivery',
        [field('Signed Fleet project', project)], async () => {
          const selected = projects[project.value];
          show(await call('fleet', {transfer:data.id, phase, project:selected.id, revision:selected.acceptedRevision}));
        }));
    }

    void run(directory);
  }
}
