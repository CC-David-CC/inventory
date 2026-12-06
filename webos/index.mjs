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
      installBranchTransfers(view,context,controller.signal);
      installVanStock(view,context,controller.signal,false);
    }
  }).catch(error => {
    if (!controller.signal.aborted && ![403,404].includes(error.status)) console.warn('Stock posting unavailable.',error.message);
  });
  return view;
}
