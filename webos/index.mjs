import {createAppProjectStore, mountBinaryStudio} from './binary-studio.mjs';
import manifest from './app.json' with {type:'json'};

const projectStore = createAppProjectStore({resource:manifest.id,name:manifest.name,maxBytes:32*1024*1024});

export function mount(host) {
  const view = mountBinaryStudio(host, {
    name:manifest.name, extension:manifest.extension, openExtensions:[manifest.extension],
    browserSession:true, scopedStorage:true, projectStore,
  });
  if (host.session().public.kind !== 'registered') return view;
  const controller = new AbortController();
  const dispose = view.dispose;
  view.dispose = () => { controller.abort(); dispose(); };
  view.ready.then(async () => {
    const context = await host.storage.workspaceFileContext();
    if (!context.valid() || controller.signal.aborted) return;
    const target = host.w.recordContext;
    if (target?.stockroom) {
      const {openIndoorStockroom} = await import('./indoor-stockroom.mjs');
      void openIndoorStockroom(view,context,controller.signal,target);
    }
    const {installConsignments} = await import('./consignments.mjs');
    installConsignments(view,context,controller.signal,manifest.id);
    const {installMarketTrades} = await import('./market-trades.mjs');
    installMarketTrades(view,context,controller.signal,manifest.id);
    const {installInKindSettlements} = await import('./in-kind-settlements.mjs');
    installInKindSettlements(view,context,controller.signal,manifest.id);
    const {installPurchasingAgents} = await import('./purchasing-agents.mjs');
    installPurchasingAgents(view,context,controller.signal,manifest.id);
    const {installRegionalShipments} = await import('./regional-shipments.mjs');
    if (context.valid() && !controller.signal.aborted) installRegionalShipments(view,context,controller.signal,manifest.id);
    const {installCommunityPrograms} = await import('./community-programs.mjs');
    installCommunityPrograms(view,context,controller.signal,host,'supplies');
    const {installTeamProjects} = await import('./team-projects.mjs');
    const {installStockPosting} = await import('./native/stock-posting.mjs');
    const {installReplenishment} = await import('./native/replenishment.mjs');
    const {installFarmHarvests} = await import('./native/farm-harvests.mjs');
    const {installProductionBatches} = await import('./native/production-batches.mjs');
    const {installQualityRecalls} = await import('./native/quality-recalls.mjs');
    const {installWholesaleOrders} = await import('./native/wholesale-orders.mjs');
    const {installRetailOrders} = await import('./native/retail-orders.mjs');
    const {installCountApprovals} = await import('./native/count-approvals.mjs');
    const {installBranchTransfers} = await import('./native/branch-transfers.mjs');
    const {installVanStock} = await import('./van-stock.mjs');
    await installTeamProjects(view,context,controller.signal,manifest);
    if (context.valid() && !controller.signal.aborted) {
      installStockPosting(view,context,controller.signal);
      installReplenishment(view,host,context,controller.signal);
      installFarmHarvests(view,context,controller.signal);
      installProductionBatches(view,host,context,controller.signal);
      installQualityRecalls(view,host,context,controller.signal);
      installWholesaleOrders(view,host,context,controller.signal);
      installRetailOrders(view,host,context,controller.signal);
      installCountApprovals(view,context,controller.signal);
      installBranchTransfers(view,context,controller.signal,host.commands);
      installVanStock(view,context,controller.signal,false);
    }
  }).catch(error => {
    if (!controller.signal.aborted && ![403,404].includes(error.status)) console.warn('Stock posting unavailable.',error.message);
  }).finally(() => {
    if (!controller.signal.aborted) compactTools(view.element,controller.signal);
  });
  return view;
}

// Keep the native actions, including the access checks and disabled state on each one.
function compactTools(element, signal) {
  const toolbar = element.querySelector('.binary-studio-tools');
  const actions = Array.from(toolbar.children);
  const keep = new Set(['New','Open','Save','Branch transfers']);
  const extra = actions.filter(item => !keep.has(item.textContent.trim()));
  if (!extra.some(item => !item.hidden)) return;

  const open = document.createElement('button'), dialog = document.createElement('dialog');
  const heading = document.createElement('h2'), close = document.createElement('button');
  const search = document.createElement('input'), list = document.createElement('div');
  const empty = document.createElement('p');
  open.type = close.type = 'button';
  open.textContent = 'More tools';
  open.setAttribute('aria-haspopup','dialog');
  dialog.className = 'inventory-tool-picker';
  dialog.setAttribute('aria-label','Inventory tools');
  heading.textContent = 'Inventory tools';
  close.textContent = 'Close';
  search.type = 'search';
  search.setAttribute('aria-label','Find an Inventory tool');
  search.placeholder = 'Find a tool';
  empty.textContent = 'No matching tools. Clear the search to see all tools.';
  empty.setAttribute('role','status');
  dialog.append(close,heading,search,list,empty);
  const styles = document.createElement('link');
  styles.rel = 'stylesheet';
  styles.href = new URL('./inventory-tools.css',import.meta.url);
  element.append(styles,dialog);
  const slots = extra.map(() => document.createElement('div'));
  list.append(...slots);

  function filter() {
    const terms = search.value.toLowerCase().trim().split(/\s+/);
    slots.forEach((slot,i) => {
      const text = extra[i].textContent.toLowerCase();
      slot.hidden = extra[i].hidden || !terms.every(term => text.includes(term));
    });
    empty.hidden = slots.some(slot => !slot.hidden);
  }
  search.oninput = filter;
  open.onclick = () => {
    search.value = '';
    filter();
    dialog.showModal();
    search.focus();
  };
  close.onclick = () => dialog.close();
  // Some workflows open a second dialog and require the first one to be closed.
  list.addEventListener('click', event => {
    if (event.target.closest('button:enabled, a')) dialog.close();
  }, {capture:true,signal});

  let compact = false;
  const resize = new ResizeObserver(([entry]) => {
    const narrow = entry.contentRect.width <= 760;
    if (compact === narrow || signal.aborted) return;
    compact = narrow;
    if (narrow) {
      extra.forEach((item,i) => slots[i].append(item));
      toolbar.append(open);
    } else {
      if (dialog.open) dialog.close();
      open.remove();
      toolbar.append(...actions);
    }
  });
  signal.addEventListener('abort', () => {
    resize.disconnect();
    if (dialog.open) dialog.close();
  }, {once:true});
  resize.observe(element);
}
