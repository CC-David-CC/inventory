const title = 'Count approvals';
const reasons = {spoilage: 'Spoilage', breakage: 'Breakage', correction: 'Correction'};
const states = {submitted: 'Awaiting approval', accepted: 'Accepted', declined: 'Returned for recount'};

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function field(label, control) {
  const element = node('label', label);
  element.className = 'staff-field';
  element.append(control);
  return element;
}

function select(rows, label) {
  const control = node('select');
  control.required = true;
  setChoices(control, rows, label);
  return control;
}

function setChoices(control, rows, label) {
  control.replaceChildren(new Option('Choose an option', ''));
  for (const [index, row] of rows.entries()) control.add(new Option(label(row), String(index)));
  if (rows.length === 1) control.selectedIndex = 1;
}

function note() {
  const control = node('textarea');
  control.required = true;
  control.maxLength = 300;
  control.rows = 2;
  return control;
}

function money(code, cents) {
  return new Intl.NumberFormat(undefined, {style:'currency', currency:code}).format(cents / 100);
}

function dateTime(value) {
  return new Date(value).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'medium'});
}

function factsList(rows) {
  const element = node('dl');
  for (const [label, value] of rows) element.append(node('dt', label), node('dd', value));
  return element;
}

function factLine(line, code) {
  const item = node('li');
  item.append(
    node('strong', line.name + (line.sku ? ' · ' + line.sku : '')),
    node('div', line.expected + ' → ' + line.counted + ' ' + line.unit + ' · '
      + money(code, line.beforeCents) + ' → ' + money(code, line.afterCents)),
  );
  if (line.reason) item.append(node('div', reasons[line.reason] + ' · ' + line.note));
  return item;
}

export function installCountApprovals(studio, context, signal) {
  const launch = node('button', title);
  launch.type = 'button';
  studio.element.querySelector('.binary-studio-tools').append(launch);
  launch.addEventListener('click', open, {signal});

  function open() {
    if (signal.aborted || !context.valid() || studio.element.querySelector('dialog[open]')) return;
    const dialog = node('dialog'), header = node('header'), top = node('div'), body = node('section'), status = node('p');
    dialog.className = 'binary-studio-staff';
    dialog.setAttribute('aria-label', title);
    status.setAttribute('role', 'status');
    const close = node('button', 'Close'), stop = () => dialog.close();
    close.type = 'button';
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

    async function run(action) {
      if (!dialog.open || body.inert || signal.aborted || !context.valid()) return;
      status.textContent = '';
      body.inert = true;
      try { await action(); }
      catch (error) { if (dialog.open) status.textContent = error.message; }
      finally { body.inert = false; }
    }

    function call(operation, fields = {}) {
      if (!dialog.open || signal.aborted || !context.valid()) throw new DOMException('Count approvals closed.', 'AbortError');
      return context.files.request('count-' + operation, {resource:'inventory', ...fields});
    }

    function button(label, action) {
      const control = node('button', label);
      control.type = 'button';
      control.onclick = () => run(action);
      return control;
    }

    function form(label, fields, action) {
      const control = node('form'), submit = node('button', label);
      submit.type = 'submit';
      control.append(...fields, submit);
      control.onsubmit = event => {
        event.preventDefault();
        void run(action);
      };
      return control;
    }

    function currentProject() {
      const saved = studio.inspect();
      if (!saved.project || !saved.acceptedRevision || saved.dirty) {
        throw Error('Open and save the stockroom project before continuing.');
      }
      return {project:saved.project, revision:saved.acceptedRevision};
    }

    const back = () => button('All counts', directory);

    async function directory() {
      const {businesses, counts} = await call('list');
      body.replaceChildren(button('Review saved stocktake', () => prepare(currentProject())));
      if (businesses.length) body.append(button('Connect Accounting', () => connect(businesses, currentProject())));
      if (!counts.length) body.append(node('p', 'No submitted counts.'));
      for (const count of counts) {
        const card = node('article');
        card.append(node('h3', count.location), node('p', count.stockroom + ' · ' + states[count.state]),
          node('p', count.storekeeper + ' · ' + count.counted + ' counted · ' + dateTime(count.submitted_at)),
          button('Open count', async () => show(await call('details', {submission:count.id}))));
        body.append(card);
      }
    }

    function connect(businesses, source) {
      const business = select(businesses, row => row.name);
      body.replaceChildren(back(), node('h3', 'Connect Accounting for this stockroom'),
        form('Choose business', [field('Business', business)], async () => {
          const request = {...source, business:businesses[business.value].id};
          const options = await call('options', request);
          mapping(request, options);
        }));
    }

    function mapping(source, {locations, books, currency}) {
      body.replaceChildren(back(), node('h3', 'Map the stockroom accounts'));
      if (!locations.length || !books.length) {
        body.append(node('p', 'Save a named stockroom location and an Accounting project in ' + currency + '.'));
        return;
      }
      const location = select(locations, row => row.name);
      const book = select(books, row => row.title + (row.name !== row.title && row.name !== '@primary' ? ' · ' + row.name : ''));
      const asset = select([], row => row.name), variance = select([], row => row.name);
      const accounts = kind => (books[book.value]?.accounts || []).filter(row => row.kind === kind);
      book.onchange = () => {
        setChoices(asset, accounts('inventory'), row => row.name);
        setChoices(variance, accounts('variance'), row => row.name);
      };
      book.onchange();
      body.append(form('Connect location', [field('Stockroom location', location), field('Accounting book', book),
        field('Inventory asset account', asset), field('Count variance expense account', variance)], async () => {
        const destination = books[book.value];
        await call('connect', {...source, location:locations[location.value].id, accounting:destination.project,
          accountingRevision:destination.revision, book:destination.book, asset:accounts('inventory')[asset.value].id,
          variance:accounts('variance')[variance.value].id});
        await directory();
        status.textContent = 'Location connected. Share the stockroom through Team projects so a storekeeper can count a copy.';
      }));
    }

    async function prepare(source) {
      const count = await call('preview', source);
      body.replaceChildren(back(), node('h3', count.label),
        node('p', count.counted + ' of ' + count.total + ' products counted'));
      const list = node('ul'), controls = [], fields = [];
      for (const line of count.lines) {
        list.append(factLine(line, count.currency));
        if (!line.delta) continue;
        const reason = select(Object.entries(reasons), row => row[1]), explanation = note();
        controls.push({id:line.productId, reason, explanation});
        fields.push(field('Reason for ' + line.name, reason), field('Explanation for ' + line.name, explanation));
      }
      body.append(list, form('Sign and submit count', fields, async () => {
        const explanations = Object.fromEntries(controls.map(({id, reason, explanation}) => [id,
          {reason:Object.keys(reasons)[reason.value], note:explanation.value}]));
        show(await call('submit', {...source, reasons:explanations}));
      }));
    }

    function show(count) {
      const {facts} = count;
      const amount = facts.lines.reduce((total, line) => total + line.changeCents, 0);
      body.replaceChildren(back(), node('h3', facts.label), node('p', states[count.state]));
      const rows = [
        ['Stockroom', facts.stockroom],
        ['Signed by', count.storekeeper + ' · ' + dateTime(count.submittedAt)],
        ['Observation edition', facts.observation],
        ['Starting edition', facts.basis],
        ['Counted', facts.counted + ' of ' + facts.total],
        ['Value change', money(facts.currency, amount)],
      ];
      if (count.manager) rows.push(['Reviewed by', count.manager + ' · ' + dateTime(count.decidedAt)]);
      if (count.stockRevision) rows.push(['Accepted stockroom edition', count.stockRevision]);
      if (count.journal) rows.push(['Accounting journal', count.journalRevision || 'Awaiting posting']);
      if (count.declineNote) rows.push(['Recount instructions', count.declineNote]);
      const list = node('ul');
      for (const line of facts.lines) list.append(factLine(line, facts.currency));
      body.append(factsList(rows), list);
      const decision = {submission:count.id, digest:count.digest};
      if (count.canDecide) {
        body.append(button('Accept and adjust stock', async () => show(await call('decide', {...decision, declineNote:null}))));
        const instructions = note();
        body.append(form('Return for recount', [field('Recount instructions', instructions)],
          async () => show(await call('decide', {...decision, declineNote:instructions.value}))));
      } else if (count.journal && !count.journalRevision) {
        body.append(button('Refresh posting', async () => show(await call('details', {submission:count.id}))));
      }
    }

    void run(directory);
  }
}
