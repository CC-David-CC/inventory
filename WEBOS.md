# Inventory on WebOS

The source is src/inventory at HeyPuter/everything revision 4942b165249ac1bec4109063cee242824877309e and includes the upstream lock, root MIT license and dependency notices. Run npm ci, npm test -- --maxWorkers=2 --testTimeout=30000 and npm run build.

Each .stockroom project carries a versioned Inventory backup, any active stocktake and take-out drafts, recent restore points, and product photos. The native store rebuilds its in-memory journal from that checkpoint on open. Existing journal-format files open after the app verifies that replay reproduces their saved balances. Saving writes the editable checkpoint and keeps the business history and its original local dates. The app uses the existing Desktop mount contract, mountFramedJsonProject for its per-document cache and projectAttachments for local image bytes. WebOS Files controls identity and accepted revisions. Suppliers, purchase orders and stock transfers remain Inventory workflows. External supplier messaging, live ordering and multi-user inventory updates are separate service candidates. Asset Register, Point of Sale and Accounting overlap parts of the stock workflow.

The native document loads the viewer’s project-frame-storage.js before its modules. The host mountFramedJsonProject gives that document private in-memory Web Storage and disables native IndexedDB.

## Signed stockrooms and till receipts

The PostgreSQL Files codec generates each accepted stockroom from its scoped business facts. It keeps product stock by location or expiry lot, and derives balances and quantities. Counted units are whole numbers and measured units use integer thousandths. Photos reference immutable bytes by their digest. The retained draft and restore-point data rebuild the editor's working state.

Sign in as a manager and save the stockroom from Inventory. In **Stock posting**, select the business, managed till and stock location. Both catalog and Files projects can receive a till's movements. The stockroom needs the till's mapped SKUs and the same units. A finalized signed sale, restocked return or void can then advance the stockroom revision automatically. The stock receipt identifies the corresponding accepted revision. If the destination is short, replenish it and check **Refresh stock receipts**. The earlier pending acceptance can retry. The same source event is applied once. Use **Save as** to inspect an old backup separately after signed stock movements have been received.

Pending configured movements keep exhausted destination owners eligible to finish delivery. Stock acceptance and expiry lock the same account row. A producer receives a conflict when it tries to queue a new stock movement for a retired destination. Removing a never-used retired till also removes its unused stock mapping.

Stock balances depend on the project, restore scope, product, location, expiry and accepted period. An accepted delivery points to one exact stockroom edition and can have separate activity rows by SKU. At retirement, completed counts, committed activity, purchase decisions, and changes to live stock stay at their original accepted revisions. Receipt editions keep their original photo bytes. Cleanup removes unissued draft editions, unused destination mappings and unreferenced photos. A current read grant can recover an explicitly shared stockroom as a read-only copy.

## Physical phone replay

1. Choose Management → Assets & Inventory → Inventory. Create two locations. Add a product with opening stock of 12 in the first location and attach a test image.
2. Open the product and move 5 units to the second location. Check 7 and 5 units respectively. Save as a .stockroom file, sign in afresh and open it through My files. Check both balances and the image.
3. Move another 2 units to the second location. Save and reopen. Both locations should now show 5 and 7 respectively, totaling 12. Verify that an occupied Save as leaves the existing file and edit intact.
4. In Anon add a location, save and reopen the temporary inventory. Check a fresh guest session has separate Files.
